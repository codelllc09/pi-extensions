/** Loaded only for an explicit online request. No retries or provider fallback. */
import { chunkConcurrency, type Service } from "../config/providers.ts";
import { profile, type Limits } from "../config/catalog.ts";
import { uploadChunks } from "../audio/wav.ts";
import { CloudError } from "./cloud-http.ts";
import { azure, google, qwen } from "./cloud-speech.ts";
import { baidu, doubao, tencent } from "./cloud-cn.ts";
import { xfyun } from "./cloud-xfyun.ts";
import { recognizeWithKey } from "./cloud-key.ts";

const standalone = { google, doubao, qwen, xfyun, tencent, baidu };

export async function recognize(service: Service, file: string, signal: AbortSignal, timeout: number) {
	signal.throwIfAborted();
	const defaults: Limits = service.baseUrl ? {} : profile(service.provider);
	const parts: string[] = [];
	const chunks = uploadChunks(file, {
		maxAudioSeconds: Math.min(service.maxAudioSeconds ?? Infinity, defaults.maxAudioSeconds ?? Infinity),
		maxAudioBytes: Math.min(service.maxAudioBytes ?? Infinity, defaults.maxAudioBytes ?? Infinity),
	});
	const failure = new AbortController();
	const stop = AbortSignal.any([signal, failure.signal]);
	let next = 0;

	// The async generator serves next() calls in order. Claim an index before awaiting a slice.
	async function worker() {
		try {
			while (!stop.aborted) {
				const index = next++;
				const { value, done } = await chunks.next();
				if (done || stop.aborted) return;
				parts[index] = await recognizePart(service, value, stop, timeout);
			}
		} catch (error) {
			failure.abort(error);
		}
	}

	// Drain cancelled requests before releasing the transcription slot or deleting the WAV.
	await Promise.all(Array.from({ length: chunkConcurrency(service.maxConcurrentChunks) }, worker));
	await chunks.return(undefined);
	stop.throwIfAborted();
	return parts.filter(Boolean).join("\n");
}

async function recognizePart(service: Service, wav: Blob, signal: AbortSignal, timeout: number) {
	const { provider } = service;
	const deadline = new AbortController();
	const timer = setTimeout(() => deadline.abort(), timeout);
	const stop = AbortSignal.any([signal, deadline.signal]);
	try {
		// Only JSON and WebSocket protocols need a materialized buffer.
		let text: string;
		if (provider === "azure") text = await azure(wav, stop, service);
		else if (Object.hasOwn(standalone, provider)) {
			const run = standalone[provider as keyof typeof standalone];
			const bytes = Buffer.from(await wav.arrayBuffer());
			stop.throwIfAborted();
			text = await run(bytes, stop, service);
		} else text = await recognizeWithKey(wav, stop, service);
		stop.throwIfAborted();
		return text.trim();
	} catch (error) {
		signal.throwIfAborted();
		if (deadline.signal.aborted) throw new Error("Online transcription timed out.");
		if (error instanceof CloudError) throw error;
		throw new Error(`Online transcription failed (${provider}). Check credentials and connection.`);
	} finally {
		clearTimeout(timer);
	}
}
