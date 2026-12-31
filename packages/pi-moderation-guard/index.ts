/**
 * pi-moderation-guard — keep a Pi conversation going when provider content
 * moderation or stream interruptions break a task.
 *
 * Recovery paths at the agent_before_settle boundary after a run ends with
 * an error:
 *
 * 1. Sensitive image (always active): the provider rejects a historical
 *    image ("messages[N]'s content[M] image is sensitive"). The offending
 *    image is replaced with a text placeholder through context_edit (raw
 *    history, UI, exports and the local image stay untouched), the failed
 *    assistant attempt is omitted, a visible notice names the raw
 *    provider/model ids, and Pi is asked to continue once without the image.
 * 2. Response interruption (opt-in via PI_MODERATION_FALLBACK_MODELS): when
 *    a response ends with a provider moderation, refusal, stream-cut,
 *    socket, timeout or provider 429/5xx failure after Pi's own retries,
 *    the failed attempt is omitted, the session switches to the next
 *    configured fallback model (thinking level unchanged), a visible notice
 *    is appended, and Pi continues automatically. Compaction walks the same
 *    fallback chain when the current model cannot produce a summary.
 *
 * With the environment variable unset, path 2 is inactive and behavior is
 * identical to the image-only extension.
 */
import { compact } from "@earendil-works/pi-coding-agent";
import type {
	ContextEditableContent,
	ContextEditEntryDraft,
	ExtensionAPI,
	ExtensionContext,
	SessionBoundaryDraft,
} from "@earendil-works/pi-coding-agent";

const CUSTOM_TYPE = "moderation-guard";
const FALLBACK_ENV = "PI_MODERATION_FALLBACK_MODELS";
const REMOVED_PLACEHOLDER = "[image removed: flagged as sensitive by the provider]";
const MAX_RECOVERIES = 5;

export interface SensitiveImageError {
	messageIndex: number;
	contentIndex: number;
}

export interface ContentMessageLike {
	role?: string;
	content?: unknown;
	stopReason?: string;
	errorMessage?: string;
}

export interface ContextEntryLike {
	sourceEntry: {
		id: string;
		type: string;
		message?: ContentMessageLike;
	};
	messages: ContentMessageLike[];
}

export interface FailedAssistant {
	entryId: string;
	errorMessage: string;
}

export interface ImageTarget {
	targetId: string;
	contentIndex: number;
	source: string;
	replacement: ContextEditEntryDraft["replacement"];
}

export interface RecoveryPlan {
	target: ImageTarget;
	failed: FailedAssistant;
	notice: string;
	edits: SessionBoundaryDraft[];
}

export interface ProviderInfo {
	provider: string;
	model: string;
}

export interface FallbackModelRef {
	provider: string;
	modelId: string;
}

type Blocks = Array<Record<string, unknown>>;

function blocksOf(content: unknown): Blocks | undefined {
	return Array.isArray(content) ? (content as Blocks) : undefined;
}

function imageIndices(content: unknown): number[] {
	const blocks = blocksOf(content);
	if (!blocks) return [];
	const indices: number[] = [];
	for (const [index, block] of blocks.entries()) {
		if (block?.type === "image") indices.push(index);
	}
	return indices;
}

function modelKey(ref: FallbackModelRef): string {
	return `${ref.provider}/${ref.modelId}`;
}

/** Parse "messages[N]'s content[M] image is sensitive" from a provider error. */
export function parseSensitiveImageError(errorMessage: string | undefined): SensitiveImageError | null {
	if (!errorMessage) return null;
	const match = /messages\[(\d+)\](?:'s|’s)?\s*content\[(\d+)\]\s+image\s+is\s+sensitive/i.exec(errorMessage);
	if (!match) return null;
	return { messageIndex: Number(match[1]), contentIndex: Number(match[2]) };
}

/** Parse PI_MODERATION_FALLBACK_MODELS: comma-separated provider/modelId entries. */
export function parseFallbackModels(value: string | undefined): FallbackModelRef[] {
	if (!value) return [];
	const models: FallbackModelRef[] = [];
	const seen = new Set<string>();
	for (const raw of value.split(",")) {
		const entry = raw.trim();
		const slash = entry.indexOf("/");
		if (slash <= 0 || slash === entry.length - 1) continue;
		const provider = entry.slice(0, slash).trim();
		const modelId = entry.slice(slash + 1).trim();
		if (!provider || !modelId) continue;
		const key = `${provider}/${modelId}`;
		if (seen.has(key)) continue;
		seen.add(key);
		models.push({ provider, modelId });
	}
	return models;
}

/** Ordered fallback entries after the current model (or all when it is not listed). */
export function fallbackCandidates(
	configured: readonly FallbackModelRef[],
	current: FallbackModelRef,
): FallbackModelRef[] {
	const currentKey = modelKey(current);
	const index = configured.findIndex((entry) => modelKey(entry) === currentKey);
	const ordered = index >= 0 ? configured.slice(index + 1) : configured;
	return ordered.filter((entry) => modelKey(entry) !== currentKey);
}

const ABORT_PATTERN = /^(?:operation aborted|request was aborted|aborted after \d+ retr(?:y|ies))/i;
const INTERRUPTION_PATTERNS = [
	/content[_\s-]?filter/i,
	/moderation/i,
	/sensitive/i,
	/refus(?:al|ed)/i,
	/\bsafety\b|\bpolicy\b/i,
	/stream ended without finish_reason/i,
	/stream ended before/i,
	/finish_reason\s*[:=]\s*(?:content_filter|error|sensitive)/i,
	/provider stopped with/i,
	/stream disconnected/i,
	/returned an empty response/i,
	/stopped before completing/i,
	/\bterminated\b/i,
	/connection (?:error|closed|reset)/i,
	/request timed out/i,
	/socket (?:hang up|closed|disconnected)/i,
	/ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|UND_ERR_/i,
	/network error/i,
	/http\/?2 (?:stream failed|request did not get a response)/i,
	/upstream.*(?:failed|error)/i,
	/网络错误/,
	/\b(?:429|500|502|503|504|520|524|525|529)\b/,
	/overloaded|rate[_\s-]?limit|too many requests|server[_\s-]?busy|internal[_\s-]?error|service[_\s-]?unavailable/i,
];

/** Whether a final provider error looks like a moderation or response interruption failure. */
export function isInterruptionError(errorMessage: string | undefined): boolean {
	if (!errorMessage) return false;
	const message = errorMessage.trim();
	if (ABORT_PATTERN.test(message)) return false;
	return INTERRUPTION_PATTERNS.some((pattern) => pattern.test(message));
}

function summarizeError(errorMessage: string): string {
	const singleLine = errorMessage.replace(/\s+/g, " ").trim();
	return singleLine.length > 180 ? `${singleLine.slice(0, 179)}…` : singleLine;
}

function messageText(content: unknown): string {
	const blocks = blocksOf(content);
	if (!blocks) return typeof content === "string" ? content : "";
	return blocks
		.filter((block) => block?.type === "text" && typeof block.text === "string")
		.map((block) => block.text as string)
		.join("\n");
}

/** Best human-readable source for an image, e.g. "Read image file /path/x.png". */
export function describeImageSource(content: unknown, messageIndex: number, contentIndex: number): string {
	const text = messageText(content);
	const patterns = [
		/Read image file\s+(\S+)/i,
		/\[image:\s*([^\]\s]+)\]/i,
		/((?:[A-Za-z]:[\\/]|\/)[^\s]+\.(?:png|jpe?g|gif|webp|bmp))\b/i,
	];
	for (const pattern of patterns) {
		const match = pattern.exec(text);
		if (match?.[1]) return match[1];
	}
	return `messages[${messageIndex}] content[${contentIndex}]`;
}

/** Find the failed assistant attempt recorded in model context. */
export function findFailedAssistant(entries: readonly ContextEntryLike[]): FailedAssistant | undefined {
	let failed: FailedAssistant | undefined;
	for (const entry of entries) {
		for (const message of entry.messages) {
			if (
				message.role === "assistant" &&
				message.stopReason === "error" &&
				typeof message.errorMessage === "string" &&
				message.errorMessage.trim().length > 0
			) {
				failed = { entryId: entry.sourceEntry.id, errorMessage: message.errorMessage };
			}
		}
	}
	return failed;
}

/**
 * Locate the message entry that owns the rejected image.
 *
 * Primary mapping: the provider numbers what it sees, which matches the
 * flattened projected messages (system first, each tool result separate).
 * Verify messages[N].content[M] is an image before using it. Fallback:
 * newest projected image entry.
 */
export function findImageTarget(
	entries: readonly ContextEntryLike[],
	parsed: SensitiveImageError | null,
): ImageTarget | undefined {
	const projected: Array<{ entry: ContextEntryLike; message: ContentMessageLike }> = [];
	for (const entry of entries) {
		for (const message of entry.messages) projected.push({ entry, message });
	}

	const buildTarget = (
		entry: ContextEntryLike,
		message: ContentMessageLike,
		removeIndex: number,
		sourceIndex: number,
	): ImageTarget | undefined => {
		const blocks = blocksOf(message.content);
		if (!blocks || blocks[removeIndex]?.type !== "image") return undefined;
		const replacementBlocks = blocks.filter((_, index) => index !== removeIndex).map((block) => ({ ...block }));
		replacementBlocks.push({ type: "text", text: REMOVED_PLACEHOLDER });
		return {
			targetId: entry.sourceEntry.id,
			contentIndex: removeIndex,
			source: describeImageSource(message.content, sourceIndex, removeIndex),
			replacement: { content: replacementBlocks as unknown as ContextEditableContent },
		};
	};

	if (parsed) {
		const hit = projected[parsed.messageIndex];
		if (hit) {
			const target = buildTarget(hit.entry, hit.message, parsed.contentIndex, parsed.messageIndex);
			if (target) return target;
		}
	}

	for (let index = projected.length - 1; index >= 0; index--) {
		const hit = projected[index]!;
		const images = imageIndices(hit.message.content);
		if (images.length === 0) continue;
		const target = buildTarget(hit.entry, hit.message, images[images.length - 1]!, index);
		if (target) return target;
	}
	return undefined;
}

/** Visible notice for the session transcript; English first, then Chinese. */
export function buildNotice(source: string, provider: string, model: string): string {
	return [
		`[${CUSTOM_TYPE}] Provider ${provider} (model ${model}) flagged an image as sensitive: ${source}.`,
		"The image was removed from the model context so the conversation can continue; the original message and image stay visible in this session.",
		`服务提供方 ${provider}（模型 ${model}）判定图片为敏感：${source}。已从模型上下文移除并继续对话；原消息和原图仍保留在本会话中可查看。`,
	].join("\n");
}

/** Visible notice when switching to a fallback model; English first, then Chinese. */
export function buildFallbackNotice(from: ProviderInfo, to: ProviderInfo, errorMessage: string): string {
	const reason = summarizeError(errorMessage);
	return [
		`[${CUSTOM_TYPE}] Provider ${from.provider} (model ${from.model}) interrupted the response: ${reason}`,
		`Switching to provider ${to.provider} (model ${to.model}) and continuing. The failed attempt is omitted from model context; raw history stays visible.`,
		`服务提供方 ${from.provider}（模型 ${from.model}）响应中断：${reason}`,
		`已切换到 ${to.provider}（模型 ${to.model}）并继续；失败的尝试已从模型上下文省略，原始记录仍可见。`,
	].join("\n");
}

/** Build the boundary drafts for one sensitive-image recovery. */
export function planRecovery(
	entries: readonly ContextEntryLike[],
	provider: ProviderInfo,
): RecoveryPlan | undefined {
	const failed = findFailedAssistant(entries);
	if (!failed) return undefined;
	const parsed = parseSensitiveImageError(failed.errorMessage);
	if (!parsed) return undefined;
	const target = findImageTarget(entries, parsed);
	if (!target) return undefined;

	const notice = buildNotice(target.source, provider.provider, provider.model);
	const edits: SessionBoundaryDraft[] = [
		{ type: "context_edit", targetId: target.targetId, replacement: target.replacement },
		{ type: "context_edit", targetId: failed.entryId, replacement: null },
		{
			type: "custom_message",
			customType: CUSTOM_TYPE,
			content: notice,
			display: true,
			details: {
				provider: provider.provider,
				model: provider.model,
				source: target.source,
				targetId: target.targetId,
			},
		},
	];
	return { target, failed, notice, edits };
}

/** Switch the current session to the first usable fallback model after `from`. */
async function switchToFallback(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	configured: readonly FallbackModelRef[],
	from: ProviderInfo,
): Promise<ProviderInfo | undefined> {
	const candidates = fallbackCandidates(configured, { provider: from.provider, modelId: from.model });
	for (const candidate of candidates) {
		const model = ctx.modelRegistry.find(candidate.provider, candidate.modelId);
		if (!model) continue;
		const switched = await pi.setModel(model);
		if (!switched) continue;
		return { provider: model.provider, model: model.id };
	}
	return undefined;
}

function stringHeaders(headers: Record<string, string | null | undefined> | undefined): Record<string, string> | undefined {
	if (!headers) return undefined;
	const result: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers)) {
		if (typeof value === "string") result[name] = value;
	}
	return result;
}

function buildCompactionNotice(from: ProviderInfo, to: ProviderInfo): string {
	return [
		`[${CUSTOM_TYPE}] Compaction used fallback provider ${to.provider} (model ${to.model}) because ${from.provider} (model ${from.model}) could not produce a summary.`,
		`压缩摘要已改用备用模型 ${to.provider}（模型 ${to.model}），原模型 ${from.provider}（模型 ${from.model}）无法生成摘要。`,
	].join("\n");
}

export default function moderationGuard(pi: ExtensionAPI) {
	const recoveries = new Map<string, number>();
	const keyOf = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId();

	pi.on("agent_before_settle", async (event, ctx) => {
		const key = keyOf(ctx);
		if (event.outcome !== "error") {
			recoveries.delete(key);
			return;
		}
		const configured = parseFallbackModels(process.env[FALLBACK_ENV]);
		const limit = Math.max(MAX_RECOVERIES, configured.length + 1);
		const used = recoveries.get(key) ?? 0;
		if (used >= limit) return;

		const provider: ProviderInfo = {
			provider: ctx.model?.provider ?? "unknown-provider",
			model: ctx.model?.id ?? ctx.model?.name ?? "unknown-model",
		};
		const entries = event.context.contextEntries as unknown as readonly ContextEntryLike[];

		// Sensitive images are always recoverable without configuration.
		const plan = planRecovery(entries, provider);
		if (plan) {
			recoveries.set(key, used + 1);
			return { entries: [...event.entries, ...plan.edits], continue: true };
		}

		// Model fallback is opt-in: no configured models means unchanged behavior.
		if (configured.length === 0) {
			recoveries.delete(key);
			return;
		}
		const failed = findFailedAssistant(entries);
		if (!failed || !isInterruptionError(failed.errorMessage)) {
			recoveries.delete(key);
			return;
		}
		const next = await switchToFallback(pi, ctx, configured, provider);
		if (!next) {
			recoveries.delete(key);
			return;
		}
		recoveries.set(key, used + 1);
		const notice = buildFallbackNotice(provider, next, failed.errorMessage);
		const edits: SessionBoundaryDraft[] = [
			{ type: "context_edit", targetId: failed.entryId, replacement: null },
			{
				type: "custom_message",
				customType: CUSTOM_TYPE,
				content: notice,
				display: true,
				details: {
					from: `${provider.provider}/${provider.model}`,
					to: `${next.provider}/${next.model}`,
					reason: summarizeError(failed.errorMessage),
				},
			},
		];
		return { entries: [...event.entries, ...edits], continue: true };
	});

	pi.on("session_before_compact", async (event, ctx) => {
		const configured = parseFallbackModels(process.env[FALLBACK_ENV]);
		if (configured.length === 0) return;
		const current = ctx.model;
		if (!current) return;

		const currentRef: FallbackModelRef = { provider: current.provider, modelId: current.id };
		const ordered: FallbackModelRef[] = [];
		const seen = new Set<string>();
		for (const ref of [currentRef, ...configured]) {
			const key = modelKey(ref);
			if (seen.has(key)) continue;
			seen.add(key);
			ordered.push(ref);
		}

		const from: ProviderInfo = { provider: current.provider, model: current.id };
		const thinkingLevel = pi.getThinkingLevel();
		const sessionId = ctx.sessionManager.getSessionId();

		for (const ref of ordered) {
			if (event.signal.aborted) return;
			const model = ctx.modelRegistry.find(ref.provider, ref.modelId);
			if (!model) continue;
			const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
			if (!auth.ok) continue;
			try {
				const result = await compact(
					event.preparation,
					model,
					auth.apiKey,
					stringHeaders(auth.headers),
					event.customInstructions,
					event.signal,
					thinkingLevel,
					undefined,
					auth.env,
					undefined,
					undefined,
					sessionId,
				);
				if (modelKey(ref) !== modelKey(currentRef)) {
					ctx.ui.notify(buildCompactionNotice(from, { provider: model.provider, model: model.id }), "info");
				}
				return { compaction: result };
			} catch {
				if (event.signal.aborted) return;
			}
		}
		return;
	});

	pi.on("session_shutdown", (_event, ctx) => {
		recoveries.delete(keyOf(ctx));
	});
}
