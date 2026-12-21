import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { catalog } from "../src/config/catalog.ts";
import { getConfig } from "../src/config/config.ts";
import { installHint } from "../src/config/local.ts";

const pythonPath = process.platform === "win32" ? join(".venv", "Scripts", "python.exe") : join(".venv", "bin", "python");
const setup = process.platform === "win32" ? "Run uv run --managed-python backend/setup.py" : "Run backend/setup.sh";
let dir: string;
const template = readFileSync(resolve(import.meta.dirname, "../audio-input.jsonc"), "utf8");
const configure = (value: string) => writeFileSync(join(dir, "audio-input.jsonc"), value);
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-audio-config-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", dir);
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

describe("audio settings", () => {
	it("reports missing default weights and python", () => {
		const model = join(dir, "model", "paraformer-small");
		expect(installHint("paraformer-small", dir)).toBe(setup);
		mkdirSync(dirname(join(dir, pythonPath)), { recursive: true });
		writeFileSync(join(dir, pythonPath), "");
		expect(installHint("paraformer-small", dir)).toBe(setup);
		mkdirSync(model, { recursive: true });
		writeFileSync(join(model, "tokens.txt"), "");
		expect(installHint("paraformer-small", dir)).toBe(setup);
		writeFileSync(join(model, "model.int8.onnx"), "");
		expect(installHint("paraformer-small", dir)).toBeUndefined();
	});
	it("checks the optional local worker and all Whisper files without loading it", () => {
		const id = "whisper-small";
		const hint = setup + " --whisper-small";
		const model = join(dir, "model", id);
		mkdirSync(model, { recursive: true });
		expect(installHint(id, dir)).toBe(hint);
		for (const file of ["model.bin", "config.json", "tokenizer.json", "vocabulary.txt"]) {
			writeFileSync(join(model, file), "");
		}
		expect(installHint(id, dir)).toBe(hint);
		mkdirSync(dirname(join(dir, pythonPath)), { recursive: true });
		writeFileSync(join(dir, pythonPath), "");
		expect(installHint(id, dir)).toBeUndefined();
		rmSync(join(model, "tokenizer.json"));
		expect(installHint(id, dir)).toBe(hint);
	});
	it("resolves the local template without allowing a remote service to shadow local models", () => {
		configure(template.replace('// "provider": "local"', '"provider": "local"'));
		expect(getConfig({})).toMatchObject({ localModel: "whisper-small", mode: "auto" });
		expect(() => getConfig({ PI_AUDIO_INPUT_COMMAND: "custom" })).toThrow(/either/);
		configure(JSON.stringify({ providers: { local: {
			api: "openai-transcriptions", baseUrl: "https://example.invalid/v1", models: [{ id: "whisper-small" }],
		} } }));
		expect(() => getConfig({})).toThrow(/audio-input.jsonc/);
	});
	it("uses the package-local backend independently of the project directory", () => {
		const backend = resolve(import.meta.dirname, "../backend");
		expect(getConfig({ PI_AUDIO_INPUT_DENOISE: "off", PI_AUDIO_INPUT_PREVIEW: "off" })).toEqual({
			mode: "auto", shortcut: "alt+c", manageShortcut: "alt+a", waveform: "dots",
			localModel: "paraformer-small",
			transcriber: "Paraformer Small INT8 (zh + en)",
			backend: [join(backend, pythonPath), "-I", "-B", join(backend, "transcribe.py")],
			directory: join(getAgentDir(), "audio-input"),
		});
	});
	it("only uses the bundled bilingual model for captions, including with cloud ASR", () => {
		const root = resolve(import.meta.dirname, "../backend");
		const python = join(root, pythonPath);
		const ready = existsSync(python) && ["model.int8.onnx", "tokens.txt"].every(name =>
			existsSync(join(root, "model/paraformer-small", name)));
		configure('{"provider":"azure","mode":"auto","preview":"auto"}');
		expect(getConfig({}).preview).toEqual(ready ? [python, "-I", "-B", join(root, "transcribe.py"), "--preview"] : undefined);
		expect(getConfig({ PI_AUDIO_INPUT_PREVIEW: "off" }).preview).toBeUndefined();
		configure('{"preview":"off"}');
		expect(getConfig({}).preview).toBeUndefined();
		expect(() => getConfig({ PI_AUDIO_INPUT_PREVIEW: "cloud" })).toThrow(/PREVIEW/);
	});
	it("detects the local denoiser independently of the recognizer and respects per-instance overrides", () => {
		const root = resolve(import.meta.dirname, "../backend");
		const command = [join(root, pythonPath), "-I", "-B", join(root, "denoise.py")];
		expect(getConfig({}).denoiser).toEqual(existsSync(join(root, "model/dpdfnet8.onnx")) ? command : undefined);
		configure('{"provider":"azure", "denoise":"on"}');
		const previous = getConfig({});
		expect(previous).toMatchObject({ backend: { provider: "azure" }, denoiser: command, mode: "manual" });
		expect(getConfig({ PI_AUDIO_INPUT_DENOISE: "off" }).denoiser).toBeUndefined();
		configure('{"denoise":"off"}');
		expect(getConfig({}).denoiser).toBeUndefined();
		expect(getConfig({ PI_AUDIO_INPUT_DENOISE: "on", PI_AUDIO_INPUT_COMMAND: "asr" }).denoiser).toEqual(command);
		expect(previous.denoiser).toEqual(command);
		configure('{"denoise":"unknown"}');
		expect(() => getConfig({})).toThrow(/DENOISE/);
	});
	it("keeps the offline command when cloud credentials are available", () => {
		const offline = getConfig({});
		configure(template);
		expect(getConfig({ GOOGLE_ACCESS_TOKEN: "test", AZURE_SPEECH_REGION: "test" })).toEqual(offline);
	});
	it("selects at most one provider, initially manual, by uncommenting the template", () => {
		const names = [...template.matchAll(/\/\/ "provider": "([\w-]+)"/g)].map(match => match[1]);
		const online = names.filter(provider => provider !== "local");
		expect(online.slice(0, 2)).toEqual(["azure", "google"]);
		expect(online.sort()).toEqual(Object.keys(catalog).sort());
		for (const provider of online) {
			const entry = `"provider": "${provider}"`;
			configure(template.replace("// " + entry, entry));
			expect(getConfig({})).toMatchObject({ backend: { provider }, mode: "manual" });
		}
	});
	it("allows automatic uploads after provider selection while keeping a local default", () => {
		configure('{"mode":"auto"}');
		expect(getConfig({}).backend).toBeInstanceOf(Array);
		for (const provider of Object.keys(catalog)) expect(getConfig({}, { provider }).mode).toBe("auto");
		expect(getConfig({ PI_AUDIO_INPUT_MODE: "manual" }, { provider: "minimax-cn" }).mode).toBe("manual");
	});
	it("applies the online chunk cap across model switches and rejects unsafe settings", () => {
		const offline = getConfig({});
		for (const limit of [1, 2, 3]) {
			configure(JSON.stringify({ maxConcurrentChunks: limit }));
			expect(getConfig({})).toEqual(offline);
			expect(getConfig({}, { provider: "minimax-cn" }).backend).toMatchObject({ maxConcurrentChunks: limit });
		}
		for (const value of [0, 4, -1, 1.5, null, true, "2"]) {
			configure(JSON.stringify({ maxConcurrentChunks: value }));
			expect(() => getConfig({})).toThrow(/maxConcurrentChunks/);
		}
	});
	it("honors explicit mode and waveform overrides without mutating a running session", () => {
		configure('{ /* settings */ "provider":"azure", "mode":"auto", "waveform":"mini", }');
		const original = getConfig({});
		expect(getConfig({ PI_AUDIO_INPUT_MODE: "off", PI_AUDIO_INPUT_WAVEFORM: "bold" }))
			.toMatchObject({ mode: "off", waveform: "bold" });
		expect(() => getConfig({ PI_AUDIO_INPUT_COMMAND: "custom" })).toThrow(/either/);
		configure("{}");
		expect(getConfig({}).backend).toBeInstanceOf(Array);
		expect(original).toMatchObject({ mode: "auto", waveform: "mini", backend: { provider: "azure" }, transcriber: "Azure Speech" });
	});
	it("rejects malformed or conflicting settings without echoing private values", () => {
		for (const value of ['"private"', '[]', '{"provider":"private"', '{"provider":"constructor"}',
			'{"provider":"azure","provider":"google"}', '{"provider":"google", "mode":false}',
			'{"apiKey":"private"}', '{"provider":"azure//private"}', '{"provider":""}']) {
			configure(value);
			expect(() => getConfig({})).toThrow(/audio-input\.jsonc/);
			expect(() => getConfig({})).not.toThrow(/private/);
		}
	});
	it("treats a custom executable as a single argument and reads settings per instance", () => {
		expect(getConfig({
			PI_AUDIO_INPUT_MODE: "manual", PI_AUDIO_INPUT_COMMAND: "my transcriber", PI_AUDIO_INPUT_WAVEFORM: " Lines ",
			PI_AUDIO_INPUT_DENOISE: "off",
			PI_AUDIO_INPUT_DIR: "my clips", PI_AUDIO_INPUT_KEY: "ctrl+f5", PI_AUDIO_INPUT_MANAGE_KEY: "f6",
		})).toEqual({
			mode: "manual", backend: ["my transcriber"], directory: resolve("my clips"), waveform: "lines",
			transcriber: "a custom speech recognition backend",
			shortcut: "ctrl+f5", manageShortcut: "f6",
		});
		expect(getConfig({ PI_AUDIO_INPUT_MODE: "off" }).mode).toBe("off");
	});
	it("labels only custom backends with an explicit, comment-safe display name", () => {
		const name = { PI_AUDIO_INPUT_TRANSCRIBER: "  语音识别 (V2)  " };
		expect(getConfig(name).transcriber).toMatch(/^Paraformer/);
		const custom = { PI_AUDIO_INPUT_COMMAND: "recognize" };
		expect(getConfig({ ...custom, ...name }).transcriber).toBe("语音识别 (V2)");
		for (const value of ["x -->", "a\nb", "c\x1b[2J", "x".repeat(81)]) {
			expect(() => getConfig({ ...custom, PI_AUDIO_INPUT_TRANSCRIBER: value })).toThrow(/TRANSCRIBER/);
		}
	});
	it("rejects typos and conflicting shortcuts", () => {
		expect(() => getConfig({ PI_AUDIO_INPUT_WAVEFORM: "wave" })).toThrow(/WAVEFORM/);
		expect(() => getConfig({ PI_AUDIO_INPUT_MODE: "of" })).toThrow(/MODE/);
		expect(() => getConfig({ PI_AUDIO_INPUT_KEY: "Alt+A" })).toThrow(/distinct/);
		for (const value of ["alt-c", "ctrl+shift", "alt+c+k", "ctrl+ctrl+c", "f13", "alt+"]) {
			expect(() => getConfig({ PI_AUDIO_INPUT_KEY: value })).toThrow(/PI_AUDIO_INPUT_KEY/);
			expect(() => getConfig({ PI_AUDIO_INPUT_MANAGE_KEY: value })).toThrow(/PI_AUDIO_INPUT_MANAGE_KEY/);
		}
		expect(getConfig({ PI_AUDIO_INPUT_KEY: " Alt+C ", PI_AUDIO_INPUT_MANAGE_KEY: "f6" }))
			.toMatchObject({ shortcut: "Alt+C" });
	});
	it("trims mode, denoise and preview overrides", () => {
		expect(getConfig({ PI_AUDIO_INPUT_MODE: " auto ", PI_AUDIO_INPUT_DENOISE: " off ", PI_AUDIO_INPUT_PREVIEW: " off " }))
			.toMatchObject({ mode: "auto", denoiser: undefined, preview: undefined });
		expect(getConfig({ PI_AUDIO_INPUT_MODE: "   ", PI_AUDIO_INPUT_DENOISE: "   ", PI_AUDIO_INPUT_PREVIEW: "   " }))
			.toMatchObject({ mode: "auto" });
	});
});
