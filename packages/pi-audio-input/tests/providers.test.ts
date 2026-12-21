/** Simulate speech services with isolated credentials and no network access. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getConfig } from "../src/config/config.ts";
import { choices, exactChoice } from "../src/ui/asr.ts";
import { lookupPiKey, piKeyStatus } from "../src/config/pi-key.ts";
import { required } from "../src/cloud/cloud-http.ts";
import { recognizeWithKey } from "../src/cloud/cloud-key.ts";
import { qwen } from "../src/cloud/cloud-speech.ts";
import { catalog, profile, type Provider } from "../src/config/catalog.ts";
import { selectService } from "../src/config/providers.ts";

const signal = new AbortController().signal;
const wav = Buffer.from("RIFF sample");
const upload = new Blob([wav], { type: "audio/wav" });
const request = vi.fn<typeof fetch>();
let root: string;
const configure = (value: unknown) => writeFileSync(join(root, "audio-input.jsonc"), JSON.stringify(value));

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pi-audio-provider-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", root);
	vi.stubEnv("PI_OFFLINE", "1");
	vi.stubGlobal("fetch", request.mockReset());
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

it("keeps ChatGPT login out of OpenAI ASR and accepts a separate key without logging out", async () => {
	vi.stubEnv("OPENAI_API_KEY", undefined);
	const authPath = join(root, "auth.json");
	writeFileSync(authPath, JSON.stringify({ openai: {
		type: "oauth", access: "sample-login", refresh: "sample-refresh", expires: Date.now() + 3600000,
	} }));
	const registry = new ModelRegistry(await ModelRuntime.create({ authPath, modelsPath: null, allowModelNetwork: false }));
	const resolve = vi.spyOn(registry, "getProviderAuth");
	const status = (id: string) => piKeyStatus(registry, id);
	const option = () => exactChoice(choices({}, getConfig({}), false, status), "openai");
	expect(registry.getProviderAuthStatus("openai").configured).toBe(true);
	expect(status("openai")).toBe("oauth");
	expect(option()?.description).toContain("API key required");
	expect(option()?.preferred).toBe(false);
	const { service } = selectService("openai");
	service.lookup = id => lookupPiKey(registry, id);
	await expect(recognizeWithKey(upload, signal, service)).rejects.toThrow(/OPENAI_API_KEY/);
	expect(request).not.toHaveBeenCalled();
	vi.stubEnv("OPENAI_API_KEY", "sample-env");
	expect(option()?.description).toContain("Env API key");
	expect(option()?.preferred).toBe(true);
	for (const apiKey of [undefined, "sample-override"]) {
		request.mockResolvedValueOnce(Response.json({ text: "ok" }));
		await recognizeWithKey(upload, signal, { ...service, apiKey });
		expect(request.mock.calls.at(-1)![1]?.headers).toEqual({ Authorization: "Bearer " + (apiKey ?? "sample-env") });
	}
	expect(resolve).not.toHaveBeenCalled();
});

it("uses the named Pi 1.10 API keys at the first-party endpoints only", async () => {
	const authPath = join(root, "auth.json");
	const cases = [
		["openai", "openai", "https://api.openai.com/v1/audio/transcriptions", "gpt-transcribe"],
		["deepseek", "deepseek", "https://api.deepseek.com/v1/tools/asr", null],
		["minimax-cn", "minimax-cn", "https://api.minimax.cn/v1/speech_to_text", "asr-1.0"],
		["zai-coding-cn", "zai-coding-cn", "https://open.bigmodel.cn/api/paas/v4/audio/transcriptions", "glm-asr-2512"],
	] as const;
	const credentials = cases.map(([, id]) => [id, { type: "api_key", key: "sample-" + id }]);
	writeFileSync(authPath, JSON.stringify(Object.fromEntries(credentials)));
	const registry = new ModelRegistry(await ModelRuntime.create({
		authPath, modelsPath: null, allowModelNetwork: false,
	}));
	for (const [id, pi, url, model] of cases) {
		request.mockResolvedValueOnce(Response.json({ text: "测试" }));
		const { service } = selectService(id);
		expect(piKeyStatus(registry, id)).toBe("key");
		service.lookup = name => lookupPiKey(registry, name);
		expect(await recognizeWithKey(upload, signal, service)).toBe("测试");
		const [target, init] = request.mock.calls.at(-1)!;
		expect(target).toBe(url);
		expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { Authorization: "Bearer sample-" + pi } });
		const form = init!.body as FormData;
		expect(form.get("model")).toBe(model);
		const audio = form.get("file") as File;
		expect(audio.name).toBe("clip.wav");
		expect(Buffer.from(await audio.arrayBuffer())).toEqual(wav);
	}
	expect(request).toHaveBeenCalledTimes(cases.length);
});

it("interpolates Pi templates once and never falls through to another key", async () => {
	vi.stubEnv("PI_AUDIO_EXAMPLE", "value$OTHER");
	vi.stubEnv("PI_AUDIO_MISSING", undefined);
	vi.stubEnv("DEEPSEEK_API_KEY", "unused");
	expect(required("unused", "a-$PI_AUDIO_EXAMPLE-${PI_AUDIO_EXAMPLE}-$$-$!")).toBe("a-value$OTHER-value$OTHER-$-!");
	expect(required("unused", "literal")).toBe("literal");
	expect(() => required("unused", "!command")).toThrow(/Shell/);
	const lookup = vi.fn();
	const service = { ...selectService("deepseek").service, lookup, apiKey: "$PI_AUDIO_MISSING" };
	await expect(recognizeWithKey(upload, signal, service)).rejects.toThrow(/PI_AUDIO_MISSING/);
	expect(request).not.toHaveBeenCalled();
	request.mockResolvedValueOnce(Response.json({ text: "ok" }));
	await recognizeWithKey(upload, signal, { ...service, apiKey: "literal" });
	expect(request.mock.calls[0][1]?.headers).toEqual({ Authorization: "Bearer literal" });
	expect(lookup).not.toHaveBeenCalled();
});

it("uses a model-specific limit and resolves only the selected Qwen workspace at request time", async () => {
	configure({
		provider: "qwen", model: "qwen3-asr-flash",
		providers: {
			deepseek: { apiKey: "$UNUSED" },
			qwen: {
				apiKey: "$TEST_ASR", workspaceId: "ws-test", maxAudioSeconds: 50,
				models: [{ id: "other" }, { id: "qwen3-asr-flash", maxAudioSeconds: 10, maxAudioBytes: 10000 }],
			},
		},
	});
	const { backend, mode, transcriber } = getConfig({});
	if (Array.isArray(backend)) throw new Error("Expected cloud");
	expect(backend).toMatchObject({ model: "qwen3-asr-flash", maxAudioSeconds: 10, maxAudioBytes: 10000 });
	expect(mode).toBe("manual");
	expect(transcriber).not.toContain("TEST_ASR");
	vi.stubEnv("TEST_ASR", "example");
	request.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] }));
	await qwen(wav, signal, backend);
	expect(request.mock.calls[0][0]).toContain("https://ws-test.");
	expect(request.mock.calls[0][1]?.headers).toMatchObject({ Authorization: "Bearer example" });
});

it("only sends a Cloudflare language hint when explicitly configured", async () => {
	for (const language of [undefined, "zh"]) {
		configure({
			provider: "cloudflare-workers-ai",
			providers: { "cloudflare-workers-ai": { apiKey: "sample", accountId: "example", language } },
		});
		const { backend } = getConfig({});
		if (Array.isArray(backend)) throw new Error("Expected cloud");
		request.mockResolvedValueOnce(Response.json({ success: true, result: { text: "测试" } }));
		await expect(recognizeWithKey(upload, signal, backend)).resolves.toBe("测试");
		const body = JSON.parse(request.mock.calls.at(-1)![1]!.body as string);
		expect(body.language).toBe(language);
	}
	configure({ providers: { "cloudflare-workers-ai": { language: "not a language" } } });
	expect(() => getConfig({})).toThrow(/audio-input.jsonc/);
});

it("supports private compatible endpoints without handing over any Pi credentials", async () => {
	const providers = { example: {
		baseUrl: "https://example.invalid/v1/", api: "openai-transcriptions", apiKey: "example",
		models: [{ id: "speech" }],
	} };
	configure({ providers });
	expect(getConfig({}).backend).toBeInstanceOf(Array);
	configure({ provider: "example", providers });
	const { backend, transcriber } = getConfig({});
	if (Array.isArray(backend)) throw new Error("Expected cloud");
	expect(transcriber).toContain("example.invalid");
	const lookup = vi.fn();
	request.mockResolvedValueOnce(Response.json({ text: "ok" }));
	await recognizeWithKey(upload, signal, { ...backend, lookup });
	expect(request.mock.calls[0][0]).toBe("https://example.invalid/v1/audio/transcriptions");
	expect((request.mock.calls[0][1]?.body as FormData).get("model")).toBe("speech");
	expect(lookup).not.toHaveBeenCalled();
});

it("validates nested settings without leaking secrets or permitting endpoint substitution", () => {
	const extra = { baseUrl: "https://example.invalid", apiKey: "private" };
	const withCredentials = new URL(extra.baseUrl);
	withCredentials.username = "private";
	for (const providers of [
		{ deepseek: extra }, { "zai-coding-cn": { apiKey: "!private" } }, { "zai-coding-cn": { invalid: "private" } },
		{ openai: { ...extra, baseUrl: "http://example.invalid" } }, { openai: { baseUrl: withCredentials.href } },
		{ minimax: { models: [{ id: "invalid-->" }] } }, { "zai-coding-cn": { models: [{ id: "a" }, { id: "a" }] } },
		{ "zai-coding-cn": { models: [{ id: "a", name: "bad -->" }] } },
		{ qwen: { maxAudioSeconds: 0 } }, { "zai-coding-cn": { maxAudioBytes: 44 } },
	]) {
		configure({ providers });
		expect(() => getConfig({})).toThrow(/audio-input\.jsonc/);
		expect(() => getConfig({})).not.toThrow(/private/);
	}
	writeFileSync(join(root, "audio-input.jsonc"), '{"providers":{"glm":{"apiKey":"x","apiKey":"y"}}}');
	expect(() => getConfig({})).toThrow(/Duplicate/);
});

it("checks StepFun and OpenAI form fields and rejects API errors in a successful response", async () => {
	for (const name of ["openai", "stepfun"]) {
		const service = { ...selectService(name).service, apiKey: "test" };
		request.mockResolvedValueOnce(Response.json({ text: "ok" }));
		await recognizeWithKey(upload, signal, service);
		const body = request.mock.calls.at(-1)![1]!.body as FormData;
		expect(body.get("model")).toBe(name === "openai" ? "gpt-transcribe" : "stepaudio-2.5-asr");
		expect(body.get("response_format")).toBe(name === "openai" ? null : "json");
	}
	request.mockResolvedValueOnce(Response.json({ base_resp: { status_code: 123 }, text: "private" }));
	await expect(recognizeWithKey(upload, signal, { ...selectService("minimax").service, apiKey: "test" }))
		.rejects.toThrow(/^ASR request failed\.$/);
});

it("matches every shared credential to a built-in Pi ID and keeps each request on its own endpoint", async () => {
	const pi = await ModelRuntime.create({
		authPath: join(root, "auth.json"), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false,
	});
	const ids = pi.getProviders().map(p => p.id);
	const lookup = vi.fn(async (id: string) => "fake-" + id);
	for (const id of Object.keys(catalog) as Provider[]) {
		const { api, url, model } = profile(id);
		if (!api || id === "stepfun") continue;
		expect(ids).toContain(id);
		const { service } = selectService(id);
		lookup.mockClear();
		const response = {
			text: "file", output: { text: "plan" }, success: true, result: { text: "worker" },
			choices: [{ finish_reason: "stop", message: { content: "chat" } }],
		};
		request.mockResolvedValueOnce(Response.json(response));
		const text = await recognizeWithKey(upload, signal, { ...service, accountId: "example", lookup });
		expect(lookup).toHaveBeenCalledExactlyOnceWith(id, undefined);
		const [address, init] = request.mock.calls.at(-1)!;
		expect(init?.headers).toMatchObject({ Authorization: "Bearer fake-" + id });
		expect(address).toBe(api === "workers" ? url + "/example/ai/run/" + model : url);
		if (api === "multipart") {
			const form = init!.body as FormData;
			expect([...form.keys()].at(-1)).toBe("file");
			expect(form.get("model")).toBe(model ?? null);
			expect(text).toBe("file");
			continue;
		}
		const body = JSON.parse(init!.body as string);
		if (api === "token-plan" || api === "chat") {
			const messages = api === "chat" ? body.messages : body.input.messages;
			expect(body.model).toBe(model);
			expect(messages[0].content[0].input_audio.data).toBe("data:audio/wav;base64," + wav.toString("base64"));
			if (api === "token-plan") expect(body.parameters.format).toBe("wav");
			expect(text).toBe(api === "chat" ? "chat" : "plan");
		} else {
			expect(body.audio).toBe(wav.toString("base64"));
			if (api === "gateway") expect(init!.headers).toMatchObject({ "ai-model-id": model });
			expect(text).toBe(api === "gateway" ? "file" : "worker");
		}
	}
});
