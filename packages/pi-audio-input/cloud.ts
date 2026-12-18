/** Loaded only for an explicit online request. No retries or provider fallback. */
import type { Provider } from "./config.ts";
import { uploadWav } from "./wav.ts";
import { CloudError } from "./cloud-http.ts";
import { azure, google, qwen } from "./cloud-speech.ts";
import { baidu, doubao, tencent } from "./cloud-cn.ts";
import { xfyun } from "./cloud-xfyun.ts";

const recognizeWith = { azure, google, doubao, qwen, xfyun, tencent, baidu };

export async function recognize(provider: Provider, file: string, signal: AbortSignal, timeout: number) {
	signal.throwIfAborted();
	const wav = uploadWav(file);
	const deadline = new AbortController();
	const timer = setTimeout(() => deadline.abort(), timeout);
	const stop = AbortSignal.any([signal, deadline.signal]);
	try {
		const text = await recognizeWith[provider](wav, stop);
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
