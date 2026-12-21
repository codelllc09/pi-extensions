/** Resolve settings at startup or when switching ASR. No backend is started while configuring. */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { WAVE_STYLES, type WaveStyle } from "../audio/waveform.ts";
import { backendDir, defaultLocal, type LocalModel } from "./local.ts";
import type { Service } from "./providers.ts";
import { readSettings, resolveSelection, type Selection } from "./settings.ts";

export interface Config {
	mode: "auto" | "manual" | "off";
	backend: string[] | Service;
	localModel?: LocalModel;
	denoiser?: string[];
	preview?: string[];
	transcriber: string;
	shortcut: KeyId;
	manageShortcut: KeyId;
	waveform: WaveStyle;
	directory: string;
}

export function getConfig(env: NodeJS.ProcessEnv = process.env, selection?: Selection): Config {
	const settings = readSettings();
	const { label, service, localModel } = resolveSelection(selection ?? settings, settings.providers);
	if (service) service.maxConcurrentChunks = settings.maxConcurrentChunks;
	const custom = selection ? undefined : env.PI_AUDIO_INPUT_COMMAND?.trim();
	if (custom && settings.provider) throw new Error("Choose either a provider or PI_AUDIO_INPUT_COMMAND.");
	const mode = env.PI_AUDIO_INPUT_MODE || settings.mode || (service ? "manual" : "auto");
	if (mode !== "auto" && mode !== "manual" && mode !== "off") {
		throw new Error("Set mode in audio-input.jsonc or PI_AUDIO_INPUT_MODE to auto, manual or off.");
	}
	const denoise = env.PI_AUDIO_INPUT_DENOISE || settings.denoise || "auto";
	if (denoise !== "auto" && denoise !== "on" && denoise !== "off") {
		throw new Error("Set denoise in audio-input.jsonc or PI_AUDIO_INPUT_DENOISE to auto, on or off.");
	}
	const shortcut = (env.PI_AUDIO_INPUT_KEY?.trim() || "alt+r") as KeyId;
	const manageShortcut = (env.PI_AUDIO_INPUT_MANAGE_KEY?.trim() || "alt+a") as KeyId;
	if (shortcut.toLowerCase() === manageShortcut.toLowerCase()) {
		throw new Error("Choose distinct audio recording and management shortcuts.");
	}
	const value = (env.PI_AUDIO_INPUT_WAVEFORM?.trim() || settings.waveform || "dots").toLowerCase();
	const waveform = WAVE_STYLES.find(style => style === value);
	if (!waveform) {
		throw new Error(`Set waveform in audio-input.jsonc or PI_AUDIO_INPUT_WAVEFORM to one of ${WAVE_STYLES.join(", ")}.`);
	}
	// Only an explicit display name may enter the prompt. Never expose the executable path.
	const transcriber = custom
		? env.PI_AUDIO_INPUT_TRANSCRIBER?.trim() || "a custom speech recognition backend"
		: label;
	if (custom && (transcriber.length > 80 || /[<>\p{Cc}\p{Zl}\p{Zp}]|--/u.test(transcriber))) {
		throw new Error("PI_AUDIO_INPUT_TRANSCRIBER must be a short, single-line name without markup.");
	}
	const python = [join(backendDir, ".venv/bin/python"), "-I", "-B"];
	const preview = env.PI_AUDIO_INPUT_PREVIEW || settings.preview || "auto";
	if (preview !== "auto" && preview !== "off") {
		throw new Error("Set preview in audio-input.jsonc or PI_AUDIO_INPUT_PREVIEW to auto or off.");
	}
	const captions = mode === "auto" && preview === "auto" && existsSync(python[0]) &&
		["tokens.txt", "model.int8.onnx"].every(file => existsSync(join(backendDir, "model/paraformer-small", file)));
	const worker = localModel && localModel !== defaultLocal
		? [join(backendDir, "whisper_asr.py"), join(backendDir, "model", localModel)]
		: [join(backendDir, "transcribe.py")];
	const enabled = denoise === "on" || (denoise === "auto" && existsSync(join(backendDir, "model/dpdfnet8.onnx")));
	return {
		mode, shortcut, manageShortcut, waveform, transcriber,
		localModel: custom ? undefined : localModel,
		backend: custom ? [custom] : service ?? [...python, ...worker],
		preview: captions ? [...python, join(backendDir, "transcribe.py"), "--preview"] : undefined,
		denoiser: enabled ? [...python, join(backendDir, "denoise.py")] : undefined,
		directory: resolve(env.PI_AUDIO_INPUT_DIR || join(getAgentDir(), "audio-input")),
	};
}
