/** File-backed audio with a bounded live preview and one transcription at a time. */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, openSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { privateDirectory, windowsTool } from "../private.ts";
import { setupCommand } from "../config/local.ts";
import type { Service } from "../config/providers.ts";
import { detectMicrophone, player, recorder } from "./devices.ts";
import { durationSeconds, recordingPcm, watchWaveform, type Waveform } from "./wav.ts";

export { durationSeconds };

const MAX_TEXT = 128 * 1024;
const REQUEST_TIMEOUT_MS = 120_000;

export interface LiveAudio {
	ready: Promise<{ path: string; readyAt: number }>;
	dispose: () => Promise<void>;
}

export interface Timings {
	denoiseMs?: number;
	asrMs?: number;
}

interface Captions {
	command: readonly string[];
	update: (text: string) => void;
}

export function record(
	file: string, onFrame?: (frame: Waveform) => void, denoiser?: readonly string[], captions?: Captions,
) {
	const controller = new AbortController();
	let stop = () => controller.abort();
	async function capture() {
		const { signal } = controller;
		const device = process.platform === "win32"
			? process.env.PI_AUDIO_INPUT_DEVICE?.trim() || await detectMicrophone(signal)
			: undefined;
		const { tool, command } = recorder(resolve(file), device);
		const job = run(tool, command, signal);
		stop = job.stop;
		await job.done;
		durationSeconds(file);
	}
	const stopWaveform = onFrame && watchWaveform(file, onFrame);
	const stopped = capture().finally(stopWaveform);
	// One live denoiser per Pi process. Other sessions still get batch denoising at stop.
	const live = denoiser && !queue.live ? streamDenoise(file, denoiser, stopped, controller) : undefined;
	const preview = captions && !queue.preview && !queue.busy ? streamCaptions(file, captions, stopped) : undefined;
	const done: Promise<LiveAudio | void> = stopped.finally(() => preview).then(() => live, async error => {
		await live?.dispose();
		throw error;
	});
	return {
		stop: () => stop(),
		cancel: () => controller.abort(),
		done,
	};
}

// One optional preview worker across sessions. Never wait for a final caption or reuse it as ASR output.
async function streamCaptions(file: string, captions: Captions, stopped: Promise<void>) {
	queue.preview = true;
	const controller = new AbortController();
	const stop = () => controller.abort();
	stopped.then(stop, stop);
	try {
		await run("Preview", captions.command, controller.signal,
			signal => recordingPcm(file, stopped, signal), captions.update).done;
	} catch {
		// Preview failure must not cancel the microphone, denoiser or final ASR.
	} finally {
		queue.preview = false;
	}
}

function streamDenoise(file: string, command: readonly string[], stopped: Promise<void>, controller: AbortController): LiveAudio {
	queue.live = true;
	let scratch: string | undefined;
	async function enhance() {
		try {
			scratch = privateDirectory(join(dirname(file), "denoise-"));
			const path = join(scratch, "speech.wav");
			await run("Denoising", [...command, "--stream", path], controller.signal,
				signal => recordingPcm(file, stopped, signal)).done;
			await stopped;
			if (durationSeconds(path) !== durationSeconds(file)) throw new Error("Incomplete denoised audio.");
			return { path, readyAt: performance.now() };
		} finally {
			queue.live = false;
		}
	}
	const ready = enhance();
	// A worker may fail before the user stops. Keep the original and report the failure at attachment.
	ready.catch(() => {});
	return {
		ready,
		async dispose() {
			controller.abort();
			await ready.catch(() => {});
			if (scratch) rmSync(scratch, { recursive: true, force: true });
		},
	};
}

export async function play(file: string, signal: AbortSignal): Promise<void> {
	const { tool, command } = player(resolve(file));
	await run(tool, command, signal).done;
}

export async function convertAudio(input: string, output: string, signal: AbortSignal): Promise<void> {
	if (signal.aborted) throw aborted();
	// FFmpeg can return zero when -n skips an existing file. Reserve our own output.
	try {
		closeSync(openSync(output, "wx", 0o600));
	} catch {
		throw new Error("Could not create a new ffmpeg output file.");
	}
	await run("ffmpeg", [
		"ffmpeg", "-nostdin", "-y", "-v", "error", "-xerror",
		"-protocol_whitelist", "file", "-threads", "1", "-i", resolve(input),
		"-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
		"-threads", "1", "-f", "wav", resolve(output),
	], signal).done;
	durationSeconds(output);
}

export async function transcribe(
	backend: readonly string[] | Service, file: string, signal: AbortSignal, denoiser?: readonly string[],
	timings?: Timings,
): Promise<string> {
	if (!("provider" in backend) && !backend[0]) throw new Error("Missing transcription command.");
	await acquire(signal);
	let scratch: string | undefined;
	try {
		signal.throwIfAborted();
		let input = resolve(file);
		if (denoiser) {
			const start = performance.now();
			// Wait for the worker to exit before loading ASR. Playback always uses the original.
			scratch = privateDirectory(join(dirname(input), "denoise-"));
			const enhanced = join(scratch, "speech.wav");
			await run("Denoising", [...denoiser, input, enhanced], signal).done;
			if (durationSeconds(enhanced) !== durationSeconds(input)) {
				throw new Error("Incomplete denoised audio.");
			}
			input = enhanced;
			if (timings) timings.denoiseMs = performance.now() - start;
		}
		const start = performance.now();
		let text: string;
		if ("provider" in backend) {
			const { recognize } = await import("../cloud/cloud.ts");
			text = await recognize(backend, input, signal, REQUEST_TIMEOUT_MS);
		} else {
			text = await run("Transcription", [...backend, input], signal).done;
		}
		if (timings) timings.asrMs = performance.now() - start;
		if (!text) throw new Error("Transcription returned no text.");
		return text;
	} finally {
		const next = queue.waiting.values().next().value;
		if (next) next();
		else queue.busy = false;
		if (scratch) rmSync(scratch, { recursive: true, force: true });
	}
}

// Share one model slot across Pi sessions and extension reloads to bound peak RAM.
const KEY = Symbol.for("pi.audio-input.transcription");
type Queue = { busy: boolean; live?: boolean; preview?: boolean; waiting: Set<() => void> };
const queue = (globalThis as Record<symbol, Queue>)[KEY] ??= { busy: false, waiting: new Set() };

function acquire(signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.reject(aborted());
	if (!queue.busy) {
		queue.busy = true;
		return Promise.resolve();
	}
	return new Promise((accept, reject) => {
		const start = () => {
			queue.waiting.delete(start);
			signal.removeEventListener("abort", cancel);
			accept();
		};
		const cancel = () => {
			queue.waiting.delete(start);
			reject(aborted());
		};
		queue.waiting.add(start);
		signal.addEventListener("abort", cancel, { once: true });
	});
}

function aborted() {
	return new DOMException("Audio operation cancelled.", "AbortError");
}

type Tool = ReturnType<typeof recorder | typeof player>["tool"] | "ffmpeg" | "Denoising" | "Transcription" | "Preview";

function run(
	tool: Tool, command: readonly string[], signal: AbortSignal,
	input?: (signal: AbortSignal) => AsyncIterable<Buffer>, onLine?: (text: string) => void,
) {
	if (signal.aborted) throw aborted();
	const capture = tool === "Transcription" || !!onLine;
	const interactive = tool === "FFmpeg recording";
	// Never surface the backend's argv, stderr or partial stdout on errors.
	const failed = () => new Error(tool === "Transcription"
		? `Could not start transcription. Run ${setupCommand} or check PI_AUDIO_INPUT_COMMAND.`
		: `Could not start ${tool}. Check installation and permissions.`);
	let child: ChildProcess;
	try {
		child = spawn(command[0], command.slice(1), {
			detached: process.platform !== "win32", windowsHide: true,
			stdio: [input || interactive ? "pipe" : "ignore", capture ? "pipe" : "ignore", "ignore"],
		});
	} catch {
		throw failed();
	}

	let timer: NodeJS.Timeout | undefined;
	let error: Error | undefined;
	let stopping = false;
	let closed = false;
	// Cancel the wrapper and its workers together, including during synchronous Pi exit.
	function fail(reason: Error) {
		if (error) return;
		error = reason;
		if (closed || !child.pid) return;
		if (process.platform === "win32") {
			if (child.exitCode !== null || child.signalCode !== null) return;
			const killed = spawnSync(windowsTool("taskkill"), ["/PID", String(child.pid), "/T", "/F"], {
				windowsHide: true, stdio: "ignore", timeout: 3000,
			});
			if (killed.status !== 0) child.kill();
		} else {
			try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ }
		}
	}
	const cancel = () => fail(aborted());
	const timeout = () => fail(new Error(`${tool} timed out.`));
	function stop() {
		if (stopping || closed || error) return;
		stopping = true;
		// Let the recorder flush the last samples and patch the WAV header.
		if (interactive) child.stdin!.end("q\n");
		else if (child.pid) {
			try { process.kill(-child.pid, "SIGINT"); } catch { /* already exited */ }
		}
		timer = setTimeout(timeout, 2000);
	}
	const done = new Promise<string>((accept, reject) => {
		// File processing has no duration limit. Only stopping capture has a grace period.
		if (interactive) child.stdin!.on("error", () => fail(new Error("Could not stop FFmpeg recording.")));
		signal.addEventListener("abort", cancel, { once: true });
		process.once("exit", cancel);
		let output: Buffer | undefined;
		let length = 0;
		if (onLine && child.stdout) {
			const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
			lines.on("line", text => { if (!signal.aborted) onLine(text); });
			lines.on("error", () => fail(new Error("Could not read preview.")));
		} else {
			child.stdout?.on("data", (chunk: Buffer) => {
				if (error) return;
				if (length + chunk.length > MAX_TEXT) return fail(new Error("Transcript exceeds 128 KiB."));
				output ??= Buffer.allocUnsafe(MAX_TEXT);
				length += chunk.copy(output, length);
			});
		}
		child.stdout?.once("error", () => fail(new Error("Could not read transcript.")));
		child.once("error", () => fail(failed()));
		const feed = input && child.stdin && pipeline(
			options => input(options?.signal ?? signal), child.stdin, { signal },
		).catch(() => fail(new Error(`${tool} failed while reading the recording.`)));
		child.once("close", async (code) => {
			closed = true;
			if (feed) await feed;
			clearTimeout(timer);
			process.off("exit", cancel);
			signal.removeEventListener("abort", cancel);
			// pw-record 1.6.12 exits 1 on SIGINT. record() still verifies the final WAV.
			const stopped = tool === "pw-record" && stopping && code === 1;
			if (error) reject(error);
			else if (code !== 0 && tool === "Denoising") reject(new Error(`Denoising failed. Run ${setupCommand} or disable denoising.`));
			else if (code !== 0 && !stopped) reject(new Error(`${tool} failed${code == null ? "" : ` (exit ${code})`}.`));
			else if ((tool === "pw-record" || interactive) && !stopping) reject(new Error("Recording stopped unexpectedly."));
			else accept(output?.toString("utf8", 0, length).trim() ?? "");
		});
	});
	return { stop, done };
}
