/** Synchronous speech APIs for normalized mono WAV clips. */
import type { Service } from "../config/providers.ts";
import { CloudError, post, required } from "./cloud-http.ts";

export async function qwen(wav: Buffer, signal: AbortSignal, service: Partial<Service> = {}): Promise<string> {
	const workspace = hostLabel("DASHSCOPE_WORKSPACE_ID", service.workspaceId);
	const url = `https://${workspace}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions`;
	const headers = {
		Authorization: `Bearer ${required("DASHSCOPE_API_KEY", service.apiKey)}`,
		"Content-Type": "application/json",
	};
	const audio = { type: "input_audio", input_audio: { data: `data:audio/wav;base64,${wav.toString("base64")}` } };
	const body = { model: service.model ?? "qwen3-asr-flash", messages: [{ role: "user", content: [audio] }], stream: false };
	const { data } = await post(url, headers, JSON.stringify(body), signal);
	const choice = data?.choices?.[0];
	if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") {
		throw new Error("Incomplete Qwen transcript.");
	}
	return choice.message.content;
}

export async function google(wav: Buffer, signal: AbortSignal, service: Partial<Service> = {}): Promise<string> {
	const headers = {
		Authorization: `Bearer ${required("GOOGLE_ACCESS_TOKEN", service.apiKey)}`,
		"x-goog-user-project": required("GOOGLE_CLOUD_PROJECT", service.project),
		"Content-Type": "application/json",
	};
	const config = {
		languageCode: "cmn-Hans-CN",
		alternativeLanguageCodes: ["en-US"],
		enableAutomaticPunctuation: true,
	};
	const body = { config, audio: { content: wav.toString("base64") } };
	const url = "https://speech.googleapis.com/v1/speech:recognize";
	const { data } = await post(url, headers, JSON.stringify(body), signal);
	if (!Array.isArray(data?.results)) throw new Error("Missing Google results.");
	const segments: string[] = [];
	for (const result of data.results) {
		const text = result?.alternatives?.[0]?.transcript;
		if (typeof text !== "string") throw new Error("Incomplete Google transcript.");
		segments.push(text);
	}
	return segments.join("\n");
}

export async function azure(wav: Blob, signal: AbortSignal, service: Partial<Service> = {}): Promise<string> {
	const region = hostLabel("AZURE_SPEECH_REGION", service.region);
	const url = `https://${region}.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15`;
	const headers = { "Ocp-Apim-Subscription-Key": required("AZURE_SPEECH_KEY", service.apiKey) };
	const body = new FormData();
	body.set("audio", wav, "clip.wav");
	// Empty locales select multilingual transcription, including Mandarin and English.
	body.set("definition", JSON.stringify({ locales: [] }));
	const { data } = await post(url, headers, body, signal);
	const text = data?.combinedPhrases?.[0]?.text;
	if (typeof text !== "string") throw new Error("Missing Azure transcript.");
	return text;
}

// A workspace or region may supply one DNS label, never a custom endpoint.
function hostLabel(name: string, template?: string): string {
	const label = required(name, template);
	if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) throw new CloudError(`Invalid ${name}.`);
	return label;
}
