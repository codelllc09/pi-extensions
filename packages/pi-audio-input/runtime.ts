/** File-backed audio with a bounded live preview and one transcription at a time. */
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Provider } from "./config.ts";
import { durationSeconds, watchWaveform, type Waveform } from "./wav.ts";

export { durationSeconds };

const MAX_TEXT = 128 * 1024;
const TIMEOUT_MS = 120_000;

export function record(file: string, onFrame?: (frame: Waveform) => void) {
	const controller = new AbortController();
	const job = run("pw-record", [
		"pw-record", "--rate=16000", "--channels=1", "--format=s16", "--container=wav", resolve(file),
	], controller.signal);
	const stopPreview = onFrame && watchWaveform(file, onFrame);
	return {
		stop: job.stop,
		cancel: () => controller.abort(),
		done: job.done.finally(stopPreview).then(() => { durationSeconds(file); }),
	};
}

export async function play(file: string, signal: AbortSignal): Promise<void> {
	await run("pw-play", ["pw-play", resolve(file)], signal).done;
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
	backend: readonly string[] | Provider, file: string, signal: AbortSignal, denoiser?: readonly string[],
): Promise<string> {
	if (typeof backend !== "string" && !backend[0]) throw new Error("Missing transcription command.");
	await acquire(signal);
	let scratch: string | undefined;
	try {
		signal.throwIfAborted();
		let input = resolve(file);
		if (denoiser) {
			// Wait for the worker to exit before loading ASR. Playback always uses the original.
			scratch = mkdtempSync(join(dirname(input), "denoise-"));
			const enhanced = join(scratch, "speech.wav");
			await run("Denoising", [...denoiser, input, enhanced], signal).done;
			if (durationSeconds(enhanced) !== durationSeconds(input)) {
				throw new Error("Incomplete denoised audio.");
			}
			input = enhanced;
		}
		let text: string;
		if (typeof backend === "string") {
			const { recognize } = await import("./cloud.ts");
			text = await recognize(backend, input, signal, TIMEOUT_MS);
		} else {
			text = await run("Transcription", [...backend, input], signal).done;
		}
		if (!text) throw new Error("Transcription returned no text.");
		if (Buffer.byteLength(text) > MAX_TEXT) throw new Error("Transcript exceeds 128 KiB.");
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
type Queue = { busy: boolean; waiting: Set<() => void> };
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

type Tool = "pw-record" | "pw-play" | "ffmpeg" | "Denoising" | "Transcription";

function run(tool: Tool, command: readonly string[], signal: AbortSignal) {
	if (signal.aborted) throw aborted();
	const capture = tool === "Transcription";
	// Never surface the backend's argv, stderr or partial stdout on errors.
	const failed = () => new Error(tool === "Transcription"
		? "Could not start transcription. Run backend/setup.sh or check PI_AUDIO_INPUT_COMMAND."
		: `Could not start ${tool}. Check installation and permissions.`);
	let child: ChildProcess;
	try {
		child = spawn(command[0], command.slice(1), {
			detached: true, stdio: ["ignore", capture ? "pipe" : "ignore", "ignore"],
		});
	} catch {
		throw failed();
	}

	let timer: NodeJS.Timeout | undefined;
	let error: Error | undefined;
	let stopping = false;
	let closed = false;
	// Each child leads its own process group so cancelling a wrapper also stops its model.
	function send(sig: NodeJS.Signals) {
		if (closed || !child.pid) return;
		try { process.kill(-child.pid, sig); } catch { /* already exited */ }
	}
	function fail(reason: Error) {
		error ??= reason;
		send("SIGKILL");
	}
	const cancel = () => fail(aborted());
	const timeout = () => fail(new Error(`${tool} timed out.`));
	function stop() {
		if (stopping || closed || error) return;
		stopping = true;
		send("SIGINT"); // Give pw-record time to flush the WAV header.
		timer = setTimeout(timeout, 2000);
	}
	const done = new Promise<string>((accept, reject) => {
		if (capture || tool === "ffmpeg" || tool === "Denoising") timer = setTimeout(timeout, TIMEOUT_MS);
		signal.addEventListener("abort", cancel, { once: true });
		process.once("exit", cancel);
		let output: Buffer | undefined;
		let length = 0;
		child.stdout?.on("data", (chunk: Buffer) => {
			if (error) return;
			if (length + chunk.length > MAX_TEXT) return fail(new Error("Transcript exceeds 128 KiB."));
			output ??= Buffer.allocUnsafe(MAX_TEXT);
			length += chunk.copy(output, length);
		});
		child.stdout?.once("error", () => fail(new Error("Could not read transcript.")));
		child.once("error", () => fail(failed()));
		child.once("close", (code) => {
			closed = true;
			clearTimeout(timer);
			process.off("exit", cancel);
			signal.removeEventListener("abort", cancel);
			// pw-record 1.6.12 exits 1 on SIGINT. record() still verifies the final WAV.
			const stopped = tool === "pw-record" && stopping && code === 1;
			if (error) reject(error);
			else if (code !== 0 && tool === "Denoising") reject(new Error("Denoising failed. Run backend/setup.sh or disable denoising."));
			else if (code !== 0 && !stopped) reject(new Error(`${tool} failed${code == null ? "" : ` (exit ${code})`}.`));
			else if (tool === "pw-record" && !stopping) reject(new Error("Recording stopped unexpectedly."));
			else accept(output?.toString("utf8", 0, length).trim() ?? "");
		});
	});
	return { stop, done };
}
