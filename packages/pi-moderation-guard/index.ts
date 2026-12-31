/**
 * pi-moderation-guard — keep a Pi conversation going when the provider
 * rejects a historical image as sensitive.
 *
 * Flow: the provider rejects a request with
 *   "input new_sensitive, messages[N]'s content[M] image is sensitive ..."
 * At the agent_before_settle boundary this extension locates that message
 * entry, appends a context_edit that replaces the image block with a text
 * placeholder (raw history, UI, exports and the local image stay untouched),
 * omits the failed assistant attempt from model context, appends a visible
 * notice saying which image was removed and by which provider/model, and
 * requests one continuation. Pi resends the request without the blocked
 * image, so the same image is never sent again.
 */
import type {
	ContextEditableContent,
	ContextEditEntryDraft,
	ExtensionAPI,
	ExtensionContext,
	SessionBoundaryDraft,
} from "@earendil-works/pi-coding-agent";

const CUSTOM_TYPE = "moderation-guard";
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

/** Parse "messages[N]'s content[M] image is sensitive" from a provider error. */
export function parseSensitiveImageError(errorMessage: string | undefined): SensitiveImageError | null {
	if (!errorMessage) return null;
	const match = /messages\[(\d+)\](?:'s|’s)?\s*content\[(\d+)\]\s+image\s+is\s+sensitive/i.exec(errorMessage);
	if (!match) return null;
	return { messageIndex: Number(match[1]), contentIndex: Number(match[2]) };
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

export default function sensitiveImageGuard(pi: ExtensionAPI) {
	const recoveries = new Map<string, number>();
	const keyOf = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId();

	pi.on("agent_before_settle", async (event, ctx) => {
		const key = keyOf(ctx);
		if (event.outcome !== "error") {
			recoveries.delete(key);
			return;
		}
		const used = recoveries.get(key) ?? 0;
		if (used >= MAX_RECOVERIES) return;

		const provider: ProviderInfo = {
			provider: ctx.model?.provider ?? "unknown-provider",
			model: ctx.model?.id ?? ctx.model?.name ?? "unknown-model",
		};
		const entries = event.context.contextEntries as unknown as readonly ContextEntryLike[];
		const plan = planRecovery(entries, provider);
		if (!plan) {
			recoveries.delete(key);
			return;
		}
		recoveries.set(key, used + 1);
		return {
			entries: [...event.entries, ...plan.edits],
			continue: true,
		};
	});

	pi.on("session_shutdown", (_event, ctx) => {
		recoveries.delete(keyOf(ctx));
	});
}
