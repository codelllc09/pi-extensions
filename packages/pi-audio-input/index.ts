/** Keep audio on disk. Pi's editor holds short references until interactive submission. */
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext, InputEvent, InputEventResult } from "@earendil-works/pi-coding-agent";
import { matchesKey, replaceControlCharacters, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { type Config, getConfig } from "./config.ts";
import { convertAudio, durationSeconds, play, record, transcribe } from "./runtime.ts";
import { WAVE_COLUMNS, type Waveform } from "./wav.ts";

const WIDGET = "pi-audio-input";
const ATTACH = "Attach audio file…";

interface Clip {
	label: string;
	path: string;
	recorded: boolean;
	sent: boolean;
	seconds?: number;
	text: string;
	job?: AbortController;
	failed?: boolean;
}

export default function audioInput(pi: ExtensionAPI) {
	const config = getConfig();
	let session: ReturnType<typeof openSession> | undefined;
	function close() {
		const previous = session;
		session = undefined;
		return previous?.close();
	}
	pi.on("session_start", (_, ctx) => {
		const cleanup = close();
		if (ctx.mode === "tui") session = openSession(ctx, config);
		return cleanup;
	});
	pi.on("session_shutdown", close);
	pi.on("input", (event) => session?.submit(event));
	pi.registerShortcut(config.shortcut, {
		description: "Start or stop recording audio",
		handler: () => session?.toggleRecording(),
	});
	pi.registerShortcut(config.manageShortcut, {
		description: "Manage audio attachments",
		handler: () => session?.manage(),
	});
	pi.registerCommand("audio", {
		description: "Attach a local audio file: /audio <path>",
		handler: async (args) => session?.attachFile(args),
	});
}

function openSession({ ui, cwd }: ExtensionContext, config: Config) {
	const clips = new Map<string, Clip>();
	let next = 1;
	let directory: string | undefined;
	let recording: ReturnType<typeof record> | undefined;
	let waveform: Waveform | undefined;
	let player: { clip: Clip; controller: AbortController } | undefined;
	let work = Promise.resolve();
	let refresh = () => {};
	let closed = false;

	const unsubscribe = ui.onTerminalInput((data) => {
		if (!recording || !matchesKey(data, "escape")) return;
		recording.cancel();
		return { consume: true };
	});
	ui.setWidget(WIDGET, (tui, theme) => {
		let rows: Clip[] = [];
		refresh = () => { if (!closed) tui.requestRender(); };
		return {
			invalidate() {},
			render(width) {
				rows = clips.size ? references(ui.getEditorText()) : [];
				const lines = rows.map((clip) => {
					const icon = player?.clip === clip ? "■" : "▶";
					const duration = clip.seconds ? ` ${clip.seconds.toFixed(1)}s` : "";
					const detail = clip.job ? "Transcribing…" : clip.failed ? "Transcription failed" :
						clip.text || basename(clip.path);
					const button = theme.fg("accent", `  ${icon} ${clip.label}`);
					const preview = replaceControlCharacters(detail.slice(0, 2 * width));
					return truncateToWidth(`${button}${duration}  ${preview}`, width);
				});
				if (recording) {
					const { bars = "", seconds = 0 } = waveform ?? {};
					const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
					const label = width >= 34 ? "  ● Recording " : "● ";
					const prefix = theme.fg("warning", `${label}${time}  `);
					const hint = `  ${config.shortcut} stop  ·  Esc cancel`;
					const room = width - visibleWidth(prefix);
					const suffix = room >= visibleWidth(hint) + 12 ? theme.fg("muted", hint) : "";
					const columns = Math.max(0, Math.min(WAVE_COLUMNS, room - visibleWidth(suffix)));
					const wave = bars.padStart(WAVE_COLUMNS, "▁").slice(WAVE_COLUMNS - columns);
					lines.push(truncateToWidth(prefix + theme.fg("accent", wave) + suffix, width));
				}
				return lines;
			},
			handleMouse(event) {
				const clip = rows[event.y];
				if (!clip || event.button !== "left" || event.shift || event.ctrl || event.alt ||
					event.x < 2 || event.x >= 4 + clip.label.length) return;
				if (event.type === "press") return { handled: true, render: false };
				if (event.type === "click") {
					void togglePlay(clip);
					return { handled: true };
				}
			},
		};
	}, { placement: "aboveEditor" });
	return { toggleRecording, attachFile, manage, submit, close };

	function submit(event: InputEvent): InputEventResult | undefined {
		if (event.source !== "interactive" || !clips.size) return;
		const used = references(event.text);
		if (!used.length) return;
		const blocked = used.find((clip) => clip.job || clip.failed || !isFile(clip.path));
		if (blocked) {
			// Pi clears the editor before this hook. Preserve text typed in the meantime.
			const draft = ui.getEditorText();
			if (draft !== event.text) ui.setEditorText(draft ? `${event.text}\n${draft}` : event.text);
			const reason = blocked.job ? "Still transcribing" : blocked.failed ? "Transcription failed" : "File missing";
			ui.notify(`${blocked.label} ${reason}. Use ${config.manageShortcut} to manage audio.`, "warning");
			return { action: "handled" };
		}
		const text = event.text.replace(/\[audio[1-9]\d*\]/g, (label) => {
			const clip = clips.get(label);
			if (!clip) return label;
			// Pi editor history keeps the original label. Keep its transcript until shutdown.
			clip.sent = true;
			return `[audio: ${clip.path}]${clip.text ? "\n" + clip.text : ""}`;
		});
		return { action: "transform", text };
	}

	function references(text: string): Clip[] {
		const result = new Set<Clip>();
		for (const label of text.match(/\[audio[1-9]\d*\]/g) ?? []) {
			const clip = clips.get(label);
			if (clip) result.add(clip);
		}
		return [...result];
	}

	async function toggleRecording() {
		if (recording) return recording.stop();
		player?.controller.abort();
		let path: string | undefined;
		try {
			path = join(workspace(), `recording-${randomUUID()}.wav`);
			recording = record(path, (frame) => {
				waveform = frame;
				refresh();
			});
			refresh();
			await recording.done;
			if (!closed) attach(path, durationSeconds(path));
			else discard(path);
		} catch (error) {
			if (path) discard(path);
			report(error);
		} finally {
			recording = undefined;
			waveform = undefined;
			refresh();
		}
	}

	async function attachFile(args: string) {
		const value = (args.trim() || await ui.input("Local audio file"))?.trim();
		if (closed || !value) return;
		const file = value.replace(/^(["'])(.*)\1$/, "$2");
		const path = file.startsWith("~/") ? resolve(homedir(), file.slice(2)) : resolve(cwd, file);
		if (!isFile(path) || path !== replaceControlCharacters(path)) {
			return ui.notify("Choose a local audio file.", "error");
		}
		attach(path);
	}

	function attach(path: string, seconds?: number) {
		// One owner per file, even if a recording is also attached by its path.
		for (const clip of clips.values()) {
			if (clip.path === path) return ui.pasteToEditor(clip.label);
		}
		const draft = ui.getEditorText();
		let label: string;
		do label = `[audio${next++}]`; while (draft.includes(label));
		const clip: Clip = { label, path, recorded: seconds !== undefined, seconds, sent: false, text: "" };
		clips.set(label, clip);
		ui.pasteToEditor(label);
		if (config.mode === "auto") enqueue(clip);
		else refresh();
	}

	// Serialize conversion too, so a burst of attachments cannot start parallel decoders.
	function enqueue(clip: Clip) {
		if (clip.job) return;
		const job = new AbortController();
		clip.job = job;
		clip.failed = false;
		refresh();
		work = work.then(async () => {
			if (job.signal.aborted) return;
			let converted: string | undefined;
			try {
				if (!clip.recorded) {
					try {
						// A ready-to-use WAV needs neither FFmpeg nor a second file.
						clip.seconds = durationSeconds(clip.path);
					} catch {
						converted = join(workspace(), `conversion-${randomUUID()}.wav`);
						await convertAudio(clip.path, converted, job.signal);
						if (job.signal.aborted) return;
						clip.seconds = durationSeconds(converted);
					}
				}
				const text = await transcribe(config.command, converted ?? clip.path, job.signal);
				if (!job.signal.aborted) clip.text = text.split(/\r?\n/).map(replaceControlCharacters).join("\n");
			} catch (error) {
				if (!job.signal.aborted) {
					clip.failed = true;
					report(error);
				}
			} finally {
				if (converted) discard(converted);
				if (clip.job === job) clip.job = undefined;
				refresh();
			}
		});
	}

	async function manage() {
		const visible = references(ui.getEditorText());
		if (!visible.length) return attachFile("");
		const selection = await ui.select("Audio attachments", [...visible.map((clip) => clip.label), ATTACH]);
		if (closed || !selection) return;
		if (selection === ATTACH) return attachFile("");
		const clip = clips.get(selection);
		if (!clip) return;
		const actions = [player?.clip === clip ? "Stop" : "Play"];
		if (config.mode !== "off") {
			if (!clip.job) actions.push(clip.failed ? "Retry" : "Transcribe", "Edit transcript");
			if (clip.job || clip.failed || clip.text) actions.push("Use path only");
		}
		const action = await ui.select(clip.label, [...actions, "Remove"]);
		if (closed || !action) return;
		switch (action) {
			case "Play":
				return togglePlay(clip);
			case "Stop":
				if (player?.clip === clip) player.controller.abort();
				return;
			case "Retry":
			case "Transcribe":
				return enqueue(clip);
			case "Edit transcript": {
				const text = await ui.editor("Audio transcript", clip.text);
				if (closed || text === undefined) return;
				clip.text = text.trim();
				clip.failed = false;
				break;
			}
			case "Use path only":
				clip.job?.abort();
				clip.job = undefined;
				clip.text = "";
				clip.failed = false;
				break;
			case "Remove":
				ui.setEditorText(ui.getEditorText().replaceAll(clip.label, ""));
				if (player?.clip === clip) player.controller.abort();
				clip.job?.abort();
				clips.delete(clip.label);
				if (clip.recorded && !clip.sent) discard(clip.path);
		}
		refresh();
	}

	async function togglePlay(clip: Clip) {
		if (closed || recording) return;
		player?.controller.abort();
		if (player?.clip === clip) return;
		const controller = new AbortController();
		player = { clip, controller };
		refresh();
		try {
			await play(clip.path, controller.signal);
		} catch (error) {
			report(error);
		} finally {
			if (player?.controller === controller) player = undefined;
			refresh();
		}
	}

	function workspace() {
		if (!directory) {
			mkdirSync(config.directory, { recursive: true, mode: 0o700 });
			directory = mkdtempSync(join(config.directory, "session-"));
		}
		return directory;
	}

	function discard(path: string) {
		try { rmSync(path, { force: true }); }
		catch (error) { report(error); }
	}

	function report(error: unknown) {
		if (closed || (error instanceof Error && error.name === "AbortError")) return;
		ui.notify(replaceControlCharacters(String(error)), "error");
	}

	async function close() {
		closed = true;
		unsubscribe();
		ui.setWidget(WIDGET, undefined);
		recording?.cancel();
		player?.controller.abort();
		for (const clip of clips.values()) clip.job?.abort();
		await Promise.allSettled([recording?.done, work]);
		for (const clip of clips.values()) if (clip.recorded && !clip.sent) discard(clip.path);
		if (directory) {
			try { rmdirSync(directory); } catch { /* Keep submitted recordings and unrelated files. */ }
		}
	}
}

function isFile(path: string) {
	try { return statSync(path).isFile(); } catch { return false; }
}
