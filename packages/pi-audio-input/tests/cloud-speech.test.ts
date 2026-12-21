import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { azure, google, qwen } from "../src/cloud/cloud-speech.ts";

const wav = Buffer.from("RIFF test audio");
const signal = new AbortController().signal;
const request = vi.fn<typeof fetch>();

beforeEach(() => {
	vi.stubGlobal("fetch", request);
	vi.stubEnv("DASHSCOPE_WORKSPACE_ID", "ws-123");
	vi.stubEnv("DASHSCOPE_API_KEY", "example");
	vi.stubEnv("GOOGLE_ACCESS_TOKEN", "example");
	vi.stubEnv("GOOGLE_CLOUD_PROJECT", "test-project");
	vi.stubEnv("AZURE_SPEECH_REGION", "eastus");
	vi.stubEnv("AZURE_SPEECH_KEY", "example");
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	request.mockReset();
});

it("submits a single inline WAV to the Beijing Qwen ASR workspace", async () => {
	request.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content: "测试" } }] }));
	expect(await qwen(wav, signal)).toBe("测试");
	const [url, init] = request.mock.calls[0];
	expect(url).toBe("https://ws-123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions");
	expect(init).toMatchObject({ signal, headers: { Authorization: "Bearer example" } });
	expect(JSON.parse(init!.body as string)).toEqual({
		model: "qwen3-asr-flash", stream: false,
		messages: [{ role: "user", content: [
			{ type: "input_audio", input_audio: { data: "data:audio/wav;base64," + wav.toString("base64") } },
		] }],
	});
});

it("keeps the first Google alternative for every segment in order", async () => {
	request.mockResolvedValueOnce(Response.json({ results: [
		{ alternatives: [{ transcript: "第一句" }, { transcript: "另一个候选" }] },
		{ alternatives: [{ transcript: "Second sentence" }] },
	] }));
	expect(await google(wav, signal)).toBe("第一句\nSecond sentence");
	const [url, init] = request.mock.calls[0];
	expect(url).toBe("https://speech.googleapis.com/v1/speech:recognize");
	expect(init).toMatchObject({
		signal, headers: { Authorization: "Bearer example", "x-goog-user-project": "test-project" },
	});
	expect(JSON.parse(init!.body as string)).toMatchObject({
		config: { languageCode: "cmn-Hans-CN", alternativeLanguageCodes: ["en-US"] },
		audio: { content: wav.toString("base64") },
	});
});

it("sends a generic filename to regional Azure with multilingual recognition", async () => {
	request.mockResolvedValueOnce(Response.json({ combinedPhrases: [{ text: "测试 Pi" }] }));
	expect(await azure(new Blob([wav]), signal)).toBe("测试 Pi");
	const [url, init] = request.mock.calls[0];
	expect(url).toBe("https://eastus.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15");
	expect(init!.headers).toEqual({ "Ocp-Apim-Subscription-Key": "example" });
	const form = init!.body as FormData;
	const audio = form.get("audio") as File;
	expect(audio.name).toBe("clip.wav");
	expect(Buffer.from(await audio.arrayBuffer())).toEqual(wav);
	expect(JSON.parse(form.get("definition") as string)).toEqual({ locales: [] });
});

it("rejects truncated or malformed transcripts", async () => {
	request.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "length", message: { content: "partial" } }] }));
	await expect(qwen(wav, signal)).rejects.toThrow(/Incomplete/);
	request.mockResolvedValueOnce(Response.json({ results: [{ alternatives: [{ transcript: "partial" }] }, {}] }));
	await expect(google(wav, signal)).rejects.toThrow(/Incomplete/);
	request.mockResolvedValueOnce(Response.json({ combinedPhrases: [{ text: false }] }));
	await expect(azure(new Blob([wav]), signal)).rejects.toThrow(/Missing/);
});

it("rejects malformed hosts and missing credentials before sending audio", async () => {
	vi.stubEnv("AZURE_SPEECH_REGION", "example.invalid/");
	vi.stubEnv("DASHSCOPE_WORKSPACE_ID", "example.invalid#");
	vi.stubEnv("GOOGLE_ACCESS_TOKEN", "");
	await expect(azure(new Blob([wav]), signal)).rejects.toThrow("Invalid AZURE_SPEECH_REGION.");
	await expect(qwen(wav, signal)).rejects.toThrow("Invalid DASHSCOPE_WORKSPACE_ID.");
	await expect(google(wav, signal)).rejects.toThrow(/GOOGLE_ACCESS_TOKEN/);
	expect(request).not.toHaveBeenCalled();
});
