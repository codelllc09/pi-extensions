/** ASR settings and the credential fields needed by each speech API. */
import { catalog, profile, type Provider, type Limits } from "./catalog.ts";

interface Options {
	apiKey?: string;
	region?: string;
	project?: string;
	workspaceId?: string;
	appId?: string;
	accountId?: string;
	language?: string;
	apiSecret?: string;
	secretId?: string;
	baseUrl?: string;
}

export interface Definition extends Options, Limits {
	api?: "openai-transcriptions";
	models?: ({ id: string; name?: string } & Limits)[];
}

export interface Service extends Options, Limits {
	provider: Provider;
	model?: string;
	id?: string;
	maxConcurrentChunks?: number;
	lookup?: (provider: string, baseUrl?: string) => Promise<string | undefined>;
}

export function chunkConcurrency(value: unknown = 3) {
	if (value !== 1 && value !== 2 && value !== 3) {
		throw new Error("Set maxConcurrentChunks in audio-input.jsonc to 1, 2 or 3.");
	}
	return value;
}

export const credentials: Partial<Record<Provider, Partial<Record<keyof Options, string>>>> = {
	azure: { apiKey: "AZURE_SPEECH_KEY", region: "AZURE_SPEECH_REGION" },
	google: { apiKey: "GOOGLE_ACCESS_TOKEN", project: "GOOGLE_CLOUD_PROJECT" },
	qwen: { apiKey: "DASHSCOPE_API_KEY", workspaceId: "DASHSCOPE_WORKSPACE_ID" },
	xfyun: { appId: "XFYUN_APP_ID", apiSecret: "XFYUN_API_SECRET" },
	tencent: { apiKey: "TENCENTCLOUD_SECRET_KEY", secretId: "TENCENTCLOUD_SECRET_ID" },
	baidu: { apiKey: "BAIDU_ACCESS_TOKEN" },
	"cloudflare-workers-ai": { apiKey: "CLOUDFLARE_API_KEY", accountId: "CLOUDFLARE_ACCOUNT_ID" },
	huggingface: { apiKey: "HF_TOKEN" },
	"vercel-ai-gateway": { apiKey: "AI_GATEWAY_API_KEY" },
};

export function keyVariable(provider: Provider) {
	return credentials[provider]?.apiKey ?? provider.replaceAll("-", "_").toUpperCase() + "_API_KEY";
}

export function selectService(id: string, definitions?: Record<string, Definition>, model?: string) {
	const builtIn = Object.hasOwn(catalog, id);
	const def = definitions && Object.hasOwn(definitions, id) ? definitions[id] : {};
	if (!builtIn && def.api !== "openai-transcriptions") throw invalid();
	const provider = builtIn ? id as Provider : "openai";
	const { api, models, ...options } = def;
	const selected = model ?? models?.[0].id ?? profile(provider).model;
	const entry = models?.find(m => m.id === selected);
	if (model && (!profile(provider).model || (models && !entry))) throw invalid();
	const service: Service = {
		provider, id, ...options, model: selected,
		maxAudioSeconds: entry?.maxAudioSeconds ?? options.maxAudioSeconds,
		maxAudioBytes: entry?.maxAudioBytes ?? options.maxAudioBytes,
	};
	// Show the destination, never the URL path or credentials.
	const name = options.baseUrl ? new URL(options.baseUrl).host : profile(provider).name;
	const modelName = entry?.name ?? selected;
	return { service, label: selected ? name + " · " + modelName : name };
}

export function checkDefinitions(value: unknown): asserts value is Record<string, Definition> {
	if (!object(value)) throw invalid();
	for (const [id, def] of Object.entries(value)) {
		if (id === "local" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id) || !object(def)) throw invalid();
		const provider = Object.hasOwn(catalog, id) ? id as Provider : undefined;
		const allowed = ["apiKey", "maxAudioSeconds", "maxAudioBytes"];
		if (provider) allowed.push(...Object.keys(credentials[provider] ?? {}));
		if (provider === "cloudflare-workers-ai") allowed.push("language");
		checkLimits(def);
		if (def.language !== undefined && (!text(def.language) || !/^[a-z]{2,3}$/.test(def.language))) throw invalid();
		if (!provider || provider === "openai") {
			allowed.push("api", "baseUrl");
			if (def.api !== undefined && def.api !== "openai-transcriptions") throw invalid();
			if (!provider && (!def.baseUrl || !def.models || !def.api)) throw invalid();
			if (def.baseUrl !== undefined) {
				if (!text(def.baseUrl)) throw invalid();
				let url;
				try { url = new URL(def.baseUrl); } catch { throw invalid(); }
				if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw invalid();
			}
		}
		if (!provider || profile(provider).model) allowed.push("models");
		for (const [key, field] of Object.entries(def)) {
			if (!allowed.includes(key)) throw invalid();
			if (key === "maxAudioSeconds" || key === "maxAudioBytes") continue;
			if (key !== "models") {
				if (!text(field) || field.startsWith("!")) throw invalid();
				continue;
			}
			if (!Array.isArray(field) || !field.length) throw invalid();
			const ids = new Set<string>();
			for (const entry of field) {
				if (!object(entry) || !modelId(entry.id) || ids.has(entry.id) ||
					Object.keys(entry).some(k => !["id", "name", "maxAudioSeconds", "maxAudioBytes"].includes(k)) ||
					(entry.name !== undefined && (!text(entry.name) || /[<>\p{Zl}\p{Zp}]|--/u.test(entry.name)))) throw invalid();
				checkLimits(entry);
				ids.add(entry.id);
			}
		}
	}
}

function checkLimits(value: Record<string, unknown>) {
	for (const key of ["maxAudioSeconds", "maxAudioBytes"]) {
		const n = value[key];
		if (n !== undefined && (typeof n !== "number" || !Number.isSafeInteger(n) || n < (key === "maxAudioBytes" ? 46 : 1))) {
			throw invalid();
		}
	}
}

export function modelId(value: unknown): value is string {
	return typeof value === "string" && /^(?:@cf\/)?[a-z0-9][a-z0-9._:/-]{0,119}$/i.test(value) && !value.includes("--") && !value.includes("..");
}

function object(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): value is string {
	return typeof value === "string" && !!value.trim() && !/\p{Cc}/u.test(value);
}

function invalid() {
	return new Error("Invalid provider or model in audio-input.jsonc.");
}
