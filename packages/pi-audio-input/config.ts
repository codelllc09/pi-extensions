/** Resolve settings once per Pi instance. No backend is started while configuring. */
import { join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { WAVE_STYLES, type WaveStyle } from "./waveform.ts";

export interface Config {
	mode: "auto" | "manual" | "off";
	command: string[];
	shortcut: KeyId;
	manageShortcut: KeyId;
	waveform: WaveStyle;
	directory: string;
}

export function getConfig(env: NodeJS.ProcessEnv = process.env): Config {
	const mode = env.PI_AUDIO_INPUT_MODE || "auto";
	if (mode !== "auto" && mode !== "manual" && mode !== "off") {
		throw new Error("PI_AUDIO_INPUT_MODE must be auto, manual or off.");
	}
	const shortcut = (env.PI_AUDIO_INPUT_KEY?.trim() || "alt+m") as KeyId;
	const manageShortcut = (env.PI_AUDIO_INPUT_MANAGE_KEY?.trim() || "alt+a") as KeyId;
	if (shortcut.toLowerCase() === manageShortcut.toLowerCase()) {
		throw new Error("Choose distinct audio recording and management shortcuts.");
	}
	const value = env.PI_AUDIO_INPUT_WAVEFORM?.trim().toLowerCase() || "dots";
	const waveform = WAVE_STYLES.find(style => style === value);
	if (!waveform) throw new Error(`PI_AUDIO_INPUT_WAVEFORM must be one of ${WAVE_STYLES.join(", ")}.`);
	const custom = env.PI_AUDIO_INPUT_COMMAND?.trim();
	const backend = join(import.meta.dirname, "backend");
	return {
		mode, shortcut, manageShortcut, waveform,
		command: custom ? [custom] : [
			join(backend, ".venv/bin/python"), "-I", "-B", join(backend, "transcribe.py"),
		],
		directory: resolve(env.PI_AUDIO_INPUT_DIR || join(getAgentDir(), "audio-input")),
	};
}
