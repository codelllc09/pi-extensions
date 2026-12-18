/** Only explicitly safe errors reach the UI. Never show URLs, headers or response bodies. */
export class CloudError extends Error {}

export function required(name: string): string {
	const value = process.env[name]?.trim();
	if (!value) throw new CloudError(`Set ${name} to use this transcription service.`);
	return value;
}

export async function post(url: string, headers: Record<string, string>, body: string | Blob | FormData, signal: AbortSignal) {
	if (new URL(url).protocol !== "https:") throw new Error("HTTPS required.");
	signal.throwIfAborted();
	const response = await fetch(url, { method: "POST", headers, body, signal, redirect: "error" });
	if (!response.ok) {
		await response.body?.cancel();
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
