import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getConfig } from "../config";

describe("audio settings", () => {
	it("uses the package-local backend independently of the project directory", () => {
		const backend = resolve(import.meta.dirname, "../backend");
		expect(getConfig({})).toEqual({
			mode: "auto", shortcut: "alt+m", manageShortcut: "alt+a", waveform: "dots",
			transcriber: "Zipformer Small CTC INT8 (sherpa-onnx)",
			command: [join(backend, ".venv/bin/python"), "-I", "-B", join(backend, "transcribe.py")],
			directory: join(getAgentDir(), "audio-input"),
		});
	});
	it("keeps the offline command when cloud credentials are available", () => {
		const config = getConfig({ GOOGLE_APPLICATION_CREDENTIALS: "credentials.json", AZURE_SPEECH_REGION: "test" });
		expect(config.command).toEqual(getConfig({}).command);
	});
	it("treats a custom executable as a single argument and reads settings per instance", () => {
		expect(getConfig({
			PI_AUDIO_INPUT_MODE: "manual", PI_AUDIO_INPUT_COMMAND: "my transcriber", PI_AUDIO_INPUT_WAVEFORM: " Lines ",
			PI_AUDIO_INPUT_DIR: "my clips", PI_AUDIO_INPUT_KEY: "ctrl+f5", PI_AUDIO_INPUT_MANAGE_KEY: "f6",
		})).toEqual({
			mode: "manual", command: ["my transcriber"], directory: resolve("my clips"), waveform: "lines",
			transcriber: "a custom speech recognition backend",
			shortcut: "ctrl+f5", manageShortcut: "f6",
		});
		expect(getConfig({ PI_AUDIO_INPUT_MODE: "off" }).mode).toBe("off");
	});
	it("labels only custom backends with an explicit, comment-safe display name", () => {
		const name = { PI_AUDIO_INPUT_TRANSCRIBER: "  语音识别 (V2)  " };
		expect(getConfig(name).transcriber).toMatch(/^Zipformer/);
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
	});
});
