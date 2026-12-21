/** Keep audio on disk. Pi's editor holds short references until interactive submission. */
import { randomUUID } from "node:crypto";
import { mkdirSync, rmdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext, InputEvent, InputEventResult } from "@earendil-works/pi-coding-agent";
import { matchesKey, replaceControlCharacters, truncateToWidth } from "@earendil-works/pi-tui";
import { type Config, getConfig } from "./src/config/config.ts";
import { chooseAsr } from "./src/ui/asr.ts";
import { RateLimitError } from "./src/cloud/cloud-http.ts";
import { installHint } from "./src/config/local.ts";
import { credentialStatus, lookupPiKey, piKeyStatus } from "./src/config/pi-key.ts";
import { privateDirectory } from "./src/private.ts";
import { saveSelection } from "./src/config/settings.ts";
import { convertAudio, durationSeconds, play, record, transcribe, type LiveAudio, type Timings } from "./src/audio/runtime.ts";
import type { Waveform } from "./src/audio/wav.ts";
import { renderRecording, WAVE_STYLES } from "./src/audio/waveform.ts";

const WIDGET = "pi-audio-input";
const ATTACH = "Attach audio file…";

interface Clip {
	label: string;
	path: string;
	recorded: boolean;
	sent: boolean;
	seconds?: number;
	transcript?: Transcript;
	job?: { controller: AbortController; done: Promise<void> };
	pathOnly?: boolean;
	timing?: string;
	failed?: boolean;
}

interface Transcript {
	text: string;
	transcriber?: string;
	edited?: boolean;
}

interface Recording {
	clip: Clip;
	stop: () => void;
	cancel: () => void;
	done: Promise<void>;
	frame?: Waveform;
	caption?: string;
}

export default function audioInput(pi: ExtensionAPI) {
	const config = getConfig();
	const prompts = { depth: 0 };
	let session: ReturnType<typeof openSession> | undefined;
	function close() {
		const previous = session;
		session = undefined;
		return previous?.close();
	}
	pi.on("ui_prompt_start", () => { prompts.depth++; });
	pi.on("ui_prompt_end", () => { prompts.depth = Math.max(0, prompts.depth - 1); });
	pi.on("session_start", async (_, ctx) => {
		await close();
		prompts.depth = 0;
		if (ctx.mode === "tui") session = openSession(ctx, getConfig(), prompts);
	});
	pi.on("session_shutdown", close);
	pi.on("input", (event) => session?.submit(event));
	pi.registerShortcut(config.shortcut, {
		description: "Start or stop recording audio (Enter to submit, Esc to cancel)",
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
	pi.registerCommand("asr", {
		description: "Select speech recognition model: /asr [provider or model]",
		handler: async (args) => session?.selectAsr(args),
	});
}

function openSession(ctx: ExtensionContext, config: Config, prompts: { depth: number }) {
	const { ui, cwd, modelRegistry } = ctx;
	const lookup = (id: string, baseUrl?: string) => lookupPiKey(modelRegistry, id, baseUrl);
	const clips = new Map<string, Clip>();
	const rateLimited = new Set<string>();
	let next = 1;
	let directory: string | undefined;
	let recording: Recording | undefined;
	let waveStyle = config.waveform;
	let player: { clip: Clip; controller: AbortController; done: Promise<void> } | undefined;
	let work = Promise.resolve();
	let waiting = 0;
	const waitingClips = new Map<Clip, number>();
	let refresh = () => {};
	const lifetime = new AbortController();
	const { signal } = lifetime;

	const unsubscribe = ui.onTerminalInput((data) => {
		if (!recording || prompts.depth > 0) return;
		if (matchesKey(data, "escape")) {
			recording.cancel();
			return { consume: true };
		}
		// Pi can queue Enter behind another prompt before this input hook runs.
		if (matchesKey(data, "enter") && references(ui.getEditorText()).includes(recording.clip)) {
			recording.stop();
		}
	});
	ui.setWidget(WIDGET, (tui, theme) => {
		let rows: Clip[] = [];
		let strip: ReturnType<typeof renderRecording> | undefined;
		refresh = () => { if (!signal.aborted) tui.requestRender(); };
		return {
			invalidate() {},
			render(width) {
				rows = clips.size ? attachments() : [];
				const lines = rows.map((clip) => {
					const icon = player?.clip === clip ? "■" : "▶";
					const duration = clip.seconds ? ` ${clip.seconds.toFixed(1)}s` : "";
					const detail = clip.job ? "Transcribing…" : clip.failed ? "Transcription failed" :
						clip.transcript?.text || pendingLabel(clip);
					const button = theme.fg("accent", `  ${icon} ${clip.label}`);
					const preview = replaceControlCharacters(detail.slice(0, 2 * width));
					return truncateToWidth(`${button}${duration}  ${preview}`, width);
				});
				strip = recording
					? renderRecording(theme, width, waveStyle, config.shortcut, recording.frame, recording.caption)
					: undefined;
				if (strip) lines.push(...strip.lines);
				if (waiting) lines.push(truncateToWidth(theme.fg("accent", "  Transcribing…"), width));
				return lines;
			},
			handleMouse(event) {
				if (event.button !== "left" || event.shift || event.ctrl || event.alt) return;
				const { x, y } = event;
				const clip = rows[y];
				if (recording && strip && y >= rows.length && y < rows.length + strip.lines.length) {
					const onWave = x >= strip.start && x < strip.end;
					const onPicker = y - rows.length === Math.floor(strip.lines.length / 2) &&
						x >= strip.pickerStart && x < strip.pickerStart + strip.pickerWidth;
					if (!onWave && !onPicker) return;
					if (event.type === "press") return { handled: true, render: false };
					if (event.type === "click") {
						waveStyle = WAVE_STYLES[(WAVE_STYLES.indexOf(waveStyle) + 1) % WAVE_STYLES.length];
						return { handled: true };
					}
					return;
				}
				if (!clip || x < 2 || x >= 4 + clip.label.length) return;
				if (event.type === "press") return { handled: true, render: false };
				if (event.type === "click") {
					void togglePlay(clip);
					return { handled: true };
				}
			},
		};
	}, { placement: "aboveEditor" });
	return { toggleRecording, attachFile, selectAsr, manage, submit, close };

	function pendingLabel(clip: Clip) {
		const file = basename(clip.path);
		if (clip.pathOnly || config.mode !== "manual") return file;
		const action = config.manageShortcut + " → Transcribe";
		const destination = Array.isArray(config.backend) ? "" : " · Upload to " + config.transcriber;
		return action + destination + (clip.recorded ? "" : " · " + file);
	}

	async function selectAsr(args: string) {
		try {
			const picked = await chooseAsr(ctx, config, args);
			if (!picked || signal.aborted) return;
			const { item, save } = picked;
			const next = getConfig(process.env, item.value === "custom" ? undefined : item.selection);
			const hint = installHint(next.localModel);
			if (hint) return ui.notify(hint, "warning");
			// Credentials or overrides can disappear while the picker is open.
			if (!Array.isArray(next.backend) &&
				!credentialStatus(next.backend, (id, url) => piKeyStatus(modelRegistry, id, url)).configured) return;
			if (save) {
				await saveSelection(item.selection, signal);
				if (signal.aborted) return;
			}
			config = {
				...config, backend: next.backend, localModel: next.localModel,
				transcriber: next.transcriber, mode: next.mode, preview: next.preview,
			};
			const online = !Array.isArray(config.backend);
			const status = config.mode === "off" ? "transcription off" : online && config.mode === "auto"
				? "automatic upload" : config.mode === "manual" ? "manual · " + config.manageShortcut : "automatic";
			ui.notify(`${save ? "Default ASR" : "ASR"} · ${config.transcriber} · ${status}`, "info");
			refresh();
		} catch (error) {
			report(error);
		}
	}

	function submit(event: InputEvent) {
		// Other extensions can queue mid-turn input and resend it with source "extension".
		if ((event.source !== "interactive" && event.source !== "extension") || !clips.size) return;
		const used = references(event.text);
		if (!used.length) return;
		const active = recording && used.includes(recording.clip) ? recording : undefined;
		if (!active && !used.some(clip => clip.job)) return expand(event, used);
		return waitForAudio(event, used, active);
	}

	async function waitForAudio(event: InputEvent, used: Clip[], active?: Recording): Promise<InputEventResult> {
		// Pi already cleared the editor. Keep this input hook pending, not the next draft.
		waiting++;
		for (const clip of used) waitingClips.set(clip, (waitingClips.get(clip) ?? 0) + 1);
		refresh();
		try {
			if (active) {
				active.stop();
				await active.done;
				if (signal.aborted) return { action: "handled" };
				if (!clips.has(active.clip.label)) {
					const text = event.text.replaceAll(active.clip.label, "");
					return unsent({ ...event, text }, "Recording unavailable.");
				}
			}
			const jobs = used.flatMap(clip => clip.job ? [clip.job] : []);
			await Promise.allSettled(jobs.map(job => job.done));
			if (signal.aborted) return { action: "handled" };
			const missing = used.filter(clip => !clips.has(clip.label));
			const text = missing.reduce((value, clip) => value.replaceAll(clip.label, ""), event.text);
			const remaining = used.filter(clip => clips.has(clip.label));
			const cleaned = { ...event, text };
			if (!remaining.length) {
				if (!text.trim()) return { action: "handled" };
				return unsent(cleaned, missing.length ? "Audio removed." : "Transcription cancelled.");
			}
			if (jobs.some(job => job.controller.signal.aborted) &&
				!remaining.every(clip => clip.pathOnly || clip.transcript)) {
				return unsent(cleaned, "Transcription cancelled.");
			}
			return expand(cleaned, remaining);
		} finally {
			waiting--;
			for (const clip of used) {
				const count = (waitingClips.get(clip) ?? 0) - 1;
				if (count > 0) waitingClips.set(clip, count);
				else waitingClips.delete(clip);
			}
			refresh();
		}
	}

	function unsent(event: InputEvent, reason: string): InputEventResult {
		// An occupied editor belongs to the next message. Pi retains the original in history.
		const occupied = !!ui.getEditorText();
		if (!occupied) ui.setEditorText(event.text);
		const hint = occupied ? "Recall the message from editor history." : `Use ${config.manageShortcut} to manage audio.`;
		ui.notify(`${reason} Message not sent. ${hint}`, "warning");
		return { action: "handled" };
	}

	function expand(event: InputEvent, used: Clip[]): InputEventResult {
		const blocked = used.find(clip => !isFile(clip.path) || clip.job || clip.failed || (!clip.transcript && !clip.pathOnly));
		if (blocked) {
			const reason = !isFile(blocked.path) ? "File missing" : blocked.failed ? "Transcription failed" : "Transcript required";
			return unsent(event, `${blocked.label} ${reason}.`);
		}
		const text = event.text.replace(/\[audio[1-9]\d*\]/g, (label, offset: number) => {
			const clip = clips.get(label);
			if (!clip) return label;
			// Pi editor history keeps the original label. Keep its transcript until shutdown.
			clip.sent = true;
			const path = `[audio: ${clip.path}]`;
			if (!clip.transcript) return path;
			const next = event.text[offset + label.length];
			const newline = next && next !== "\n" && next !== "\r" ? "\n" : "";
			return path + "\n" + formatTranscript(clip.transcript) + newline;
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

	function attachments() {
		const visible = references(ui.getEditorText());
		for (const clip of waitingClips.keys()) if (!visible.includes(clip)) visible.push(clip);
		return visible.filter(clip => clip !== recording?.clip);
	}

	async function toggleRecording() {
		if (recording) return recording.stop();
		player?.controller.abort();
		try {
			const path = join(workspace(), `recording-${randomUUID()}.wav`);
			const automatic = config.mode === "auto";
			const command = automatic && config.preview;
			const recorder = record(path, frame => {
				if (recording?.clip.path !== path) return;
				recording.frame = frame;
				refresh();
			}, automatic ? config.denoiser : undefined, command ? {
				command,
				update: text => {
					if (recording?.clip.path !== path) return;
					recording.caption = text;
					refresh();
				},
			} : undefined);
			const clip = insertClip(path, true);
			const done = finishRecording(clip, recorder.done, config);
			recording = { clip, stop: recorder.stop, cancel: recorder.cancel, done, caption: command ? "" : undefined };
			refresh();
			await done;
		} catch (error) {
			report(error);
		}
	}

	async function finishRecording(clip: Clip, done: Promise<LiveAudio | void>, target: Config) {
		let live: LiveAudio | undefined;
		try {
			live = (await done) || undefined;
			if (signal.aborted) return;
			clip.seconds = durationSeconds(clip.path);
			if (target.mode === "auto") {
				enqueue(clip, target, live);
				live = undefined; // The queued job now owns the temporary WAV.
			}
		} catch (error) {
			clips.delete(clip.label);
			discard(clip.path);
			if (!signal.aborted && ui.getEditorText().includes(clip.label)) {
				ui.setEditorText(ui.getEditorText().replaceAll(clip.label, ""));
			}
			report(error);
		} finally {
			recording = undefined;
			refresh();
			await live?.dispose().catch(report);
		}
	}

	async function attachFile(args: string) {
		const value = (args.trim() || await ui.input("Local audio file"))?.trim();
		if (signal.aborted || !value) return;
		const file = value.replace(/^(["'])(.*)\1$/, "$2");
		const path = file.startsWith("~/") ? resolve(homedir(), file.slice(2)) : resolve(cwd, file);
		if (!isFile(path) || path !== replaceControlCharacters(path)) {
			return ui.notify("Choose a local audio file.", "error");
		}
		// One owner per file, even if a recording is also attached by its path.
		for (const clip of clips.values()) {
			if (clip.path === path) {
				ui.pasteToEditor(clip.label);
				return;
			}
		}
		const clip = insertClip(path, false);
		if (config.mode === "auto") enqueue(clip);
		else refresh();
	}

	function insertClip(path: string, recorded: boolean) {
		const draft = ui.getEditorText();
		let label: string;
		do label = `[audio${next++}]`; while (draft.includes(label));
		const clip: Clip = { label, path, recorded, sent: false, pathOnly: config.mode === "off" };
		clips.set(label, clip);
		ui.pasteToEditor(label);
		return clip;
	}

	// Serialize conversion too, so a burst of attachments cannot start parallel decoders.
	function enqueue(clip: Clip, target = config, live?: LiveAudio) {
		if (clip.job) return;
		const start = performance.now();
		const timing: Timings = {};
		// A later /asr switch must not redirect queued audio or change its source label.
		const backend = Array.isArray(target.backend) ? target.backend : { ...target.backend, lookup };
		const job = new AbortController();
		let cleanup: Promise<void> | undefined;
		const cancel = () => { cleanup ??= live?.dispose().catch(report); };
		if (live) job.signal.addEventListener("abort", cancel, { once: true });
		clip.pathOnly = false;
		clip.failed = false;
		clip.timing = undefined;
		work = work.then(async () => {
			let converted: string | undefined;
			try {
				if (job.signal.aborted) return;
				const hint = installHint(target.localModel);
				if (hint) throw new Error(hint);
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
				let input = converted ?? clip.path;
				if (live) {
					const { path, readyAt } = await live.ready;
					job.signal.removeEventListener("abort", cancel);
					if (job.signal.aborted) return;
					timing.denoiseMs = Math.max(0, readyAt - start);
					input = path;
				}
				const denoiser = clip.recorded && !live ? target.denoiser : undefined;
				// Check at dispatch so clips already queued obey a previous HTTP 429.
				if (!Array.isArray(backend) && rateLimited.has(backend.id ?? backend.provider)) {
					backend.maxConcurrentChunks = 1;
				}
				const text = await transcribe(backend, input, job.signal, denoiser, timing);
				if (!job.signal.aborted) {
					const clean = text.split(/\r?\n/).map(replaceControlCharacters).join("\n").trim();
					if (!clean) throw new Error("Transcription returned no text.");
					clip.timing = formatTimings(performance.now() - start, timing, !!live);
					clip.transcript = { text: clean, transcriber: target.transcriber };
				}
			} catch (error) {
				if (!job.signal.aborted) {
					clip.failed = true;
					if (!Array.isArray(backend) && error instanceof RateLimitError) {
						rateLimited.add(backend.id ?? backend.provider);
						ui.notify(error.message + " Using one request at a time for this provider this session.", "warning");
					} else report(error);
				}
			} finally {
				job.signal.removeEventListener("abort", cancel);
				if (live) await (cleanup ?? live.dispose().catch(report));
				if (converted) discard(converted);
				if (clip.job?.controller === job) clip.job = undefined;
				refresh();
			}
		});
		clip.job = { controller: job, done: work };
		refresh();
	}

	async function manage() {
		const visible = attachments();
		if (!visible.length) return attachFile("");
		const selection = await ui.select("Audio attachments", [...visible.map((clip) => clip.label), ATTACH]);
		if (signal.aborted || !selection) return;
		if (selection === ATTACH) return attachFile("");
		const clip = clips.get(selection);
		if (!clip) return;
		const actions = [player?.clip === clip ? "Stop" : "Play"];
		if (config.mode !== "off") {
			if (!clip.job) actions.push(clip.failed ? "Retry" : "Transcribe", "Edit transcript");
			if (!clip.pathOnly) actions.push("Use path only");
		}
		const target = config;
		const online = !Array.isArray(target.backend) && target.mode !== "off";
		const title = online ? `${clip.label} · Upload to ${target.transcriber} to transcribe` : clip.label;
		const action = await ui.select(clip.timing ? title + " · " + clip.timing : title, [...actions, "Remove"]);
		if (signal.aborted || !action) return;
		switch (action) {
			case "Play":
				return togglePlay(clip);
			case "Stop":
				if (player?.clip === clip) player.controller.abort();
				return;
			case "Retry":
			case "Transcribe":
				return enqueue(clip, target);
			case "Edit transcript": {
				const previous = clip.transcript;
				const text = (await ui.editor("Audio transcript", previous?.text ?? ""))?.trim();
				if (signal.aborted || text === undefined) return;
				if (text !== previous?.text) {
					clip.transcript = text ? { text, transcriber: previous?.transcriber, edited: true } : undefined;
					clip.pathOnly = false;
				}
				clip.failed = false;
				break;
			}
			case "Use path only":
				clip.job?.controller.abort();
				clip.job = undefined;
				clip.pathOnly = true;
				clip.timing = undefined;
				clip.transcript = undefined;
				clip.failed = false;
				break;
			case "Remove": {
				ui.setEditorText(ui.getEditorText().replaceAll(clip.label, ""));
				const playback = player?.clip === clip ? player : undefined;
				playback?.controller.abort();
				clip.job?.controller.abort();
				clips.delete(clip.label);
				if (playback) await playback.done.catch(() => {});
				if (clip.recorded && !clip.sent) discard(clip.path);
			}
		}
		refresh();
	}

	async function togglePlay(clip: Clip) {
		if (signal.aborted || recording) return;
		player?.controller.abort();
		if (player?.clip === clip) return;
		const controller = new AbortController();
		player = { clip, controller, done: play(clip.path, controller.signal) };
		refresh();
		try {
			await player.done;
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
			directory = privateDirectory(join(config.directory, "session-"));
		}
		return directory;
	}

	function discard(path: string) {
		try { rmSync(path, { force: true }); }
		catch (error) { report(error); }
	}

	function report(error: unknown) {
		if (signal.aborted || (error instanceof Error && error.name === "AbortError")) return;
		ui.notify(replaceControlCharacters(error instanceof Error ? error.message : String(error)), "error");
	}

	async function close() {
		lifetime.abort();
		unsubscribe();
		ui.setWidget(WIDGET, undefined);
		recording?.cancel();
		player?.controller.abort();
		for (const clip of clips.values()) clip.job?.controller.abort();
		await Promise.allSettled([recording?.done, player?.done, work]);
		for (const clip of clips.values()) if (clip.recorded && !clip.sent) discard(clip.path);
		if (directory) {
			try { rmdirSync(directory); } catch { /* Keep submitted recordings and unrelated files. */ }
		}
	}
}

/** Total includes queueing. Streaming only counts the tail after capture. */
function formatTimings(total: number, { denoiseMs, asrMs }: Timings, live: boolean) {
	const seconds = (ms: number) => (ms / 1000).toFixed(2) + "s";
	let text = "Ready in " + seconds(total);
	if (denoiseMs !== undefined) text += (live ? " · Denoise tail " : " · Denoise ") + seconds(denoiseMs);
	if (asrMs !== undefined) text += " · ASR " + seconds(asrMs);
	return text;
}

/** Wrap only on submission so the preview and editor always use the plain transcript. */
function formatTranscript({ text, transcriber, edited }: Transcript): string {
	const source = transcriber
		? `Transcribed by ${transcriber}${edited ? " and edited by the user" : ""}.`
		: "Provided by the user.";
	// Use a longer fence than any backtick sequence in the recorded or edited text.
	let length = 3;
	for (const run of text.matchAll(/`{3,}/g)) length = Math.max(length, run[0].length + 1);
	const fence = "`".repeat(length);
	return [
		`<!-- Begin transcript. ${source} -->`,
		fence + "text", text, fence,
		"<!-- End transcript -->",
	].join("\n");
}

function isFile(path: string) {
	try { return statSync(path).isFile(); } catch { return false; }
}
