/** Only explicitly safe errors reach the UI. Never show URLs, headers or response bodies. */
export class CloudError extends Error {}
export class RateLimitError extends CloudError {}

// Pi-style literals and interpolation, without command execution or recursive expansion.
export function required(name: string, template?: string): string {
	if (template?.startsWith("!")) throw new CloudError("Shell commands are not supported in audio-input.jsonc.");
	const value = template === undefined ? process.env[name]?.trim() : template.replace(
		/\$(?:([$!])|\{([a-zA-Z_][a-zA-Z_0-9]*)\}|([a-zA-Z_][a-zA-Z_0-9]*))/g,
		(_, escape, braced, plain) => {
			if (escape) return escape;
			const variable = braced ?? plain;
			const env = Object.hasOwn(process.env, variable) && process.env[variable];
			if (!env) throw new CloudError(`Set ${variable} to use this transcription service.`);
			return env;
		},
	).trim();
	if (!value) throw new CloudError(`Set ${name} to use this transcription service.`);
	return value;
}

export async function post(url: string, headers: Record<string, string>, body: string | Blob | FormData, signal: AbortSignal) {
	if (new URL(url).protocol !== "https:") throw new Error("HTTPS required.");
	signal.throwIfAborted();
	const response = await fetch(url, { method: "POST", headers, body, signal, redirect: "error" });
	if (!response.ok) {
		await response.body?.cancel();
		if (response.status === 429) throw new RateLimitError("Transcription rate limited (HTTP 429).");
		throw new CloudError(`Transcription failed (HTTP ${response.status}).`);
	}
	// Bound the decoded response too, even when the server uses chunked transfer.
	const chunks: Uint8Array[] = [];
	let size = 0;
	if (!response.body) throw new Error("Empty response.");
	for await (const chunk of response.body) {
		size += chunk.length;
		if (size > 1024 * 1024) throw new Error("Response too large.");
		chunks.push(chunk);
	}
	return { headers: response.headers, data: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
}
