/** Speech services using a Bearer key. Resolve only the chosen provider without changing process.env. */
import { profile } from "./catalog.ts";
import { CloudError, post, required } from "./cloud-http.ts";
import type { Service } from "./providers.ts";

export async function recognizeWithKey(wav: Blob, signal: AbortSignal, service: Service): Promise<string> {
	const { provider, model, baseUrl } = service;
	const { api, url } = profile(provider);
	if (!url || !api || (baseUrl && provider !== "openai")) throw new Error("Invalid speech endpoint.");
	const key = await resolveKey(service);
	signal.throwIfAborted();
	const headers = { Authorization: "Bearer " + key };
	if (api === "multipart") {
		const endpoint = baseUrl ? baseUrl.replace(/\/+$/, "") + "/audio/transcriptions" : url;
		const body = new FormData();
		if (provider !== "deepseek") {
			if (!model) throw new Error("Missing ASR model.");
			body.set("model", model);
		}
		if (provider === "stepfun") body.set("response_format", "json");
		// xAI requires file to be the last field.
		body.set("file", wav, "clip.wav");
		const { data } = await post(endpoint, headers, body, signal);
		if (data?.error || (data?.base_resp && data.base_resp.status_code !== 0)) throw new Error("ASR request failed.");
		return transcript(data?.text);
	}

	if (!model) throw new Error("Missing ASR model.");
	const json = { ...headers, "Content-Type": "application/json" };
	const audio = Buffer.from(await wav.arrayBuffer()).toString("base64");
	signal.throwIfAborted();
	if (api === "gateway") {
		const { data } = await post(url, {
			...json, "ai-gateway-protocol-version": "0.0.1", "ai-transcription-model-specification-version": "4",
			"ai-model-id": model,
		}, JSON.stringify({ audio, mediaType: "audio/wav" }), signal);
		return transcript(data?.text);
	}
	if (api === "workers") {
		const id = required("CLOUDFLARE_ACCOUNT_ID", service.accountId);
		if (!/^[a-z0-9_-]+$/i.test(id)) throw new CloudError("Invalid Cloudflare account ID.");
		const { data } = await post(`${url}/${id}/ai/run/${model}`, json, JSON.stringify({ audio }), signal);
		return transcript(data?.success && data.result?.text);
	}
	const content = [{ type: "input_audio", input_audio: { data: "data:audio/wav;base64," + audio } }];
	const messages = [{ role: "user", content }];
	if (api === "token-plan") {
		const body = { model, input: { messages }, parameters: { format: "wav" } };
		const { data } = await post(url, json, JSON.stringify(body), signal);
		return transcript(data?.output?.text);
	}
	const { data } = await post(url, json, JSON.stringify({ model, messages, stream: false }), signal);
	const choice = data?.choices?.[0];
	return transcript(choice?.finish_reason === "stop" && choice.message?.content);
}

function transcript(value: unknown): string {
	if (typeof value !== "string") throw new Error("Missing transcript.");
	return value;
}

async function resolveKey(service: Service) {
	const { provider, id, apiKey, baseUrl, lookup } = service;
	const env = provider === "huggingface" ? "HF_TOKEN" :
		provider === "vercel-ai-gateway" ? "AI_GATEWAY_API_KEY" :
		provider === "cloudflare-workers-ai" ? "CLOUDFLARE_API_KEY" :
		provider.replaceAll("-", "_").toUpperCase() + "_API_KEY";
	if (apiKey !== undefined) return required(env, apiKey);
	const key = provider !== "stepfun" && await lookup?.(id ?? provider, baseUrl);
	if (key && key.trim()) return key.trim();
	if (baseUrl) throw new CloudError("Set apiKey for this custom speech endpoint.");
	return required(env);
}
