/** Exercise real child processes without opening a microphone or an audio sink. */
import { spawnSync } from "node:child_process";
import { getEventListeners } from "node:events";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as devices from "../src/audio/devices.ts";
import { convertAudio, durationSeconds, play, record, transcribe } from "../src/audio/runtime.js";
import { setupCommand } from "../src/config/local.ts";
import { uploadChunks, watchWaveform } from "../src/audio/wav.ts";
import { post } from "../src/cloud/cloud-http.ts";
import { recognize } from "../src/cloud/cloud.ts";

let dir: string;
let file: string;
let controller: AbortController;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-audio-runtime-"));
	file = join(dir, "a $(echo ignored).wav");
	controller = new AbortController();
	vi.stubEnv("PI_AUDIO_INPUT_DEVICE", "Test microphone");
});
afterEach(() => {
	controller.abort();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	rmSync(dir, { recursive: true, force: true });
});

function wav(rate = 16000, samples = 1600) {
	const bytes = samples * 2;
	const buf = Buffer.alloc(44 + bytes);
	buf.write("RIFF");
	buf.writeUInt32LE(36 + bytes, 4);
	buf.write("WAVEfmt ", 8);
	buf.writeUInt32LE(16, 16);
	buf.writeUInt16LE(1, 20);
	buf.writeUInt16LE(1, 22);
	buf.writeUInt32LE(rate, 24);
	buf.writeUInt32LE(rate * 2, 28);
	buf.writeUInt16LE(2, 32);
	buf.writeUInt16LE(16, 34);
	buf.write("data", 36);
	buf.writeUInt32LE(bytes, 40);
	return buf;
}

// Run real subprocesses on both systems, substituting only the hardware executable.
function fakeTool(name: "recorder" | "player", body: string) {
	vi.spyOn(devices, name).mockImplementation((path: string, option?: string) => {
		const tool = name === "recorder" ? makeRecorder(path, option) : makePlayer(path);
		const script = `
			const fs = require("node:fs");
			const file = process.argv.at(-1);
			const onStop = callback => {
				if (process.platform === "win32") process.stdin.once("data", input => {
					if (input.toString().trim() !== "q") process.exit(9);
					callback();
				});
				else process.on("SIGINT", callback);
			};
			${body}
		`;
		return { ...tool, command: [...node(script), ...tool.command.slice(1)] };
	});
}

const makeRecorder = devices.recorder;
const makePlayer = devices.player;

const waitForFile = (path: string) => vi.waitFor(() => expect(existsSync(path)).toBe(true));
// Write to descriptors directly, even when Node cannot identify the sandbox's stdout socket.
const node = (script: string) => [process.execPath, "-e",
	'const emit = (s) => require("node:fs").writeFileSync(1, s);\n' + script, "--"];
const hang = node(`
	require("node:fs").writeFileSync(process.argv[1], String(process.pid));
	setInterval(() => {}, 1000);
`);

describe("recording and playback", () => {
	it.each([0, 1])("checks the finalized WAV and explicit recorder exit %i", async (code) => {
		writeFileSync(file + ".source", wav());
		fakeTool("recorder", `
			onStop(() => {
				fs.copyFileSync(file + ".source", file);
				process.exit(${code});
			});
			fs.writeFileSync(file + ".args", JSON.stringify(process.argv.slice(1)));
			setInterval(() => {}, 1000);
		`);
		const recorder = record(file);
		try {
			await waitForFile(file + ".args");
			const device = process.platform === "win32" ? "Test microphone" : undefined;
			expect(JSON.parse(readFileSync(file + ".args", "utf8"))).toEqual(makeRecorder(file, device).command.slice(1));
			recorder.stop();
			recorder.stop();
			if (device && code === 1) await expect(recorder.done).rejects.toThrow(/FFmpeg recording/);
			else await recorder.done;
			expect(durationSeconds(file)).toBe(0.1);
		} finally {
			recorder.cancel();
		}
	});

	it("rejects unsolicited exit 1 even if there is a valid WAV", async () => {
		writeFileSync(file, wav());
		fakeTool("recorder", "process.exit(1)");
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		await expect(record(file, vi.fn()).done).rejects.toThrow(/pw-record|FFmpeg recording/);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("stops preview updates when recording is cancelled", async () => {
		fakeTool("recorder", "setInterval(() => {}, 1000)");
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const recorder = record(file, vi.fn());
		expect(vi.getTimerCount()).toBe(1);
		recorder.cancel();
		await expect(recorder.done).rejects.toMatchObject({ name: "AbortError" });
		expect(vi.getTimerCount()).toBe(0);
	});

	it("cancels one recorder without affecting simultaneous playback", async () => {
		fakeTool("recorder", "setInterval(() => {}, 1000)");
		fakeTool("player", 'fs.writeFileSync(file, "playing"); setInterval(() => {}, 1000)');
		const recorder = record(file);
		const playing = play(file, controller.signal);
		recorder.cancel();
		recorder.stop();
		await expect(recorder.done).rejects.toMatchObject({ name: "AbortError" });
		await waitForFile(file);
		controller.abort();
		await expect(playing).rejects.toMatchObject({ name: "AbortError" });
	});

	it("rejects a recording with no samples after a clean stop", async () => {
		writeFileSync(file, wav(16000, 0));
		fakeTool("recorder", `
			onStop(() => process.exit(0));
			fs.writeFileSync(file + ".ready", "");
			setInterval(() => {}, 1000);
		`);
		const recorder = record(file);
		try {
			await waitForFile(file + ".ready");
			recorder.stop();
			await expect(recorder.done).rejects.toThrow(/non-empty/);
		} finally {
			recorder.cancel();
		}
	});
});

describe("live waveform", () => {
	it("waits for a header, ignores partial samples and tracks actual volume", () => {
		vi.useFakeTimers();
		const update = vi.fn();
		const stop = watchWaveform(file, update);
		try {
			vi.advanceTimersByTime(100);
			const header = wav(16000, 0);
			writeFileSync(file, header.subarray(0, 12));
			vi.advanceTimersByTime(100);
			// A metadata chunk precedes the data. Live sizes haven't been patched yet.
			appendFileSync(file, Buffer.concat([
				header.subarray(12, 36), Buffer.from("JUNK"), Buffer.from([2, 0, 0, 0, 255, 255]),
				header.subarray(36), Buffer.alloc(1599),
			]));
			vi.advanceTimersByTime(100);
			expect(update).not.toHaveBeenCalled();
			appendFileSync(file, Buffer.alloc(1));
			vi.advanceTimersByTime(100);
			expect(update).toHaveBeenLastCalledWith({ levels: [0], seconds: 0 });
			const speech = Buffer.alloc(3200);
			for (let i = 0; i < speech.length; i += 2) speech.writeInt16LE(i < 1600 ? -1024 : 30000, i);
			appendFileSync(file, speech);
			vi.advanceTimersByTime(300);
			expect(update).toHaveBeenCalledTimes(2);
			expect(update).toHaveBeenLastCalledWith({ levels: [0, 2, 7], seconds: 0 });
			expect(() => durationSeconds(file)).toThrow(/WAV/);
		} finally {
			stop();
		}
		expect(vi.getTimerCount()).toBe(0);
	});

	it("bounds the history, skips backlogs and leaves other sessions running", () => {
		vi.useFakeTimers();
		const first = vi.fn();
		const second = vi.fn();
		writeFileSync(file, wav(16000, 0));
		writeFileSync(file + ".other", wav(16000, 0));
		const stop = watchWaveform(file, first);
		const stopOther = watchWaveform(file + ".other", second);
		appendFileSync(file, Buffer.alloc(32000));
		vi.advanceTimersByTime(100);
		expect(first).toHaveBeenLastCalledWith({ levels: [0, 0, 0, 0], seconds: 1 });
		stop();
		for (let i = 0; i < 40; ++i) {
			appendFileSync(file + ".other", Buffer.alloc(3200));
			vi.advanceTimersByTime(100);
		}
		expect(first).toHaveBeenCalledTimes(1);
		expect(second).toHaveBeenLastCalledWith({ levels: Array(64).fill(0), seconds: 4 });
		stopOther();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("WAV normalization", () => {
	async function readParts(limits: Parameters<typeof uploadChunks>[1]) {
		const parts = [];
		for await (const chunk of uploadChunks(file, limits)) {
			expect(chunk.type).toBe("audio/wav");
			parts.push(Buffer.from(await chunk.arrayBuffer()));
		}
		return parts;
	}

	it("respects byte and time limits and reconstructs every sample including an odd final frame", async () => {
		const source = wav(16000, 48001);
		for (let i = 44; i < source.length; i += 2) source.writeUInt16LE(i % 65536, i);
		writeFileSync(file, source);
		const parts = await readParts({ maxAudioSeconds: 2, maxAudioBytes: 32045 });
		expect(parts).toHaveLength(4);
		for (const part of parts) {
			expect(part.length).toBeLessThanOrEqual(32044);
			expect(part.readUInt32LE(4)).toBe(part.length - 8);
			expect(part.readUInt32LE(40)).toBe(part.length - 44);
			expect(part.length % 2).toBe(0);
		}
		expect(Buffer.concat(parts.map(buffer => buffer.subarray(44))).equals(source.subarray(44))).toBe(true);
		expect(await readParts({ maxAudioSeconds: 3 })).toHaveLength(2);
		expect(await readParts({})).toHaveLength(1);
	});

	it("retains only the PCM data when preparing a clip for upload", async () => {
		const input = wav();
		input.writeInt16LE(512, 44);
		const tag = Buffer.from("LIST\x06\0\0\0hidden");
		const tagged = Buffer.concat([input.subarray(0, 36), tag, input.subarray(36), tag]);
		tagged.writeUInt32LE(tagged.length - 8, 4);
		writeFileSync(file, tagged);
		expect(await readParts({ maxAudioSeconds: 60 })).toEqual([input]);
	});

	it("rejects truncated or incorrectly formatted input", () => {
		for (const invalid of [wav().subarray(0, 16), wav().subarray(0, 44), wav(8000)]) {
			writeFileSync(file, invalid);
			expect(() => durationSeconds(file)).toThrow(/WAV/);
		}
	});

	const ffmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
	it.skipIf(ffmpeg.status !== 0)("flushes a real FFmpeg recording on stop using a synthetic source", async () => {
		const command = makeRecorder(file, "synthetic");
		const start = command.command.indexOf("-f");
		command.command.splice(start, 4, "-re", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000");
		vi.spyOn(devices, "recorder").mockReturnValue(command);
		const frame = vi.fn();
		const mic = record(file, frame);
		try {
			await vi.waitFor(() => expect(frame).toHaveBeenCalled(), { timeout: 2500 });
			mic.stop();
			await mic.done;
			expect(durationSeconds(file)).toBeGreaterThanOrEqual(0.05);
		} finally {
			mic.cancel();
			await mic.done.catch(() => {});
		}
	});

	const ffplay = spawnSync("ffplay", ["-version"], { stdio: "ignore" });
	it.skipIf(ffplay.status !== 0)("plays a local WAV through ffplay with a dummy audio device", async () => {
		vi.stubEnv("SDL_AUDIODRIVER", "dummy");
		vi.stubEnv("SDL_AUDIO_DRIVER", "dummy");
		vi.spyOn(devices, "player").mockImplementation(path => makePlayer(path, "win32"));
		writeFileSync(file, wav());
		await expect(play(file, controller.signal)).resolves.toBeUndefined();
	});

	it.skipIf(ffmpeg.status !== 0)("converts 8 kHz to mono 16 kHz with FFmpeg and refuses to overwrite", async () => {
		const output = join(dir, "normalized.wav");
		writeFileSync(file, wav(8000));
		await convertAudio(file, output, controller.signal);
		expect(durationSeconds(output)).toBe(0.2);
		await expect(convertAudio(file, output, controller.signal)).rejects.toThrow(/ffmpeg/);
		expect(durationSeconds(output)).toBe(0.2);
	});
});

describe("live microphone workers", () => {
	beforeEach(() => writeFileSync(file, wav()));

	function liveRecorder() {
		rmSync(file);
		// Live sizes remain zero until the recorder flushes its header and the last sample.
		const input = wav(16000, 180001);
		for (let i = 44; i < input.length; i += 2) input.writeUInt16LE(i % 65536, i);
		writeFileSync(file + ".source", input);
		fakeTool("recorder", `
			const source = fs.readFileSync(file + ".source");
			const recording = Buffer.from(source.subarray(0, -2));
			recording.writeUInt32LE(0, 4);
			recording.writeUInt32LE(0, 40);
			onStop(() => {
				// A live reader may already be consuming PCM. Append the last sample
				// and finalize the WAV header without truncating the recording.
				fs.appendFileSync(file, source.subarray(-2));
				fs.writeFileSync(file, source.subarray(0, 44), { flag: "r+" });
				process.exit(process.platform === "win32" ? 0 : 1);
			});
			fs.writeFileSync(file, recording);
			fs.writeFileSync(file + ".ready", "");
			setInterval(() => {}, 1000);
		`);
		return input;
	}

	it("streams local PCM captions before stop, then reaps the worker without waiting for more input", async () => {
		const input = liveRecorder();
		const command = node(`
			process.stdin.once("data", pcm => {
				emit(process.pid + "\\n" + pcm.readUInt16LE(0) + "\\n");
				const text = Buffer.from("字幕\\n");
				emit(text.subarray(0, 2));
				emit(text.subarray(2));
			});
			setInterval(() => {}, 1000);
		`);
		const update = vi.fn();
		const recorder = record(file, undefined, undefined, { command, update });
		try {
			await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith("字幕"));
			expect(update.mock.calls[1][0]).toBe(String(input.readUInt16LE(44)));
			const pid = Number(update.mock.calls[0][0]);
			recorder.stop();
			await recorder.done;
			expect(() => process.kill(pid, 0)).toThrow();
			expect(readFileSync(file).equals(input)).toBe(true);
		} finally {
			recorder.cancel();
			await recorder.done.catch(() => {});
		}
	});

	it("keeps recording on preview failure and releases the preview slot after cancellation", async () => {
		liveRecorder();
		const update = vi.fn();
		const first = record(file, undefined, undefined, { command: node("process.exit(7)"), update });
		await waitForFile(file + ".ready");
		first.stop();
		await expect(first.done).resolves.toBeUndefined();
		const next = record(file, undefined, undefined, { command: node('emit("live\\n");setInterval(() => {}, 1000)'), update });
		try {
			await vi.waitFor(() => expect(update).toHaveBeenCalledWith("live"));
			next.cancel();
			await expect(next.done).rejects.toMatchObject({ name: "AbortError" });
		} finally {
			next.cancel();
			await next.done.catch(() => {});
		}
	});

	it("keeps simultaneous recordings independent with at most one caption worker", async () => {
		liveRecorder();
		const other = file + ".other";
		writeFileSync(other + ".source", wav());
		const command = node('emit("ready\\n");setInterval(() => {}, 1000)');
		const update = vi.fn();
		const skipped = vi.fn();
		const first = record(file, undefined, undefined, { command, update });
		const second = record(other, undefined, undefined, { command, update: skipped });
		try {
			await vi.waitFor(() => expect(update).toHaveBeenCalledWith("ready"));
			await waitForFile(other + ".ready");
			second.stop();
			await second.done;
			expect(skipped).not.toHaveBeenCalled();
			expect(durationSeconds(other)).toBe(0.1);
			await waitForFile(file + ".ready");
			first.stop();
			await first.done;
			expect(readFileSync(file).equals(readFileSync(file + ".source"))).toBe(true);
		} finally {
			first.cancel();
			second.cancel();
			await Promise.allSettled([first.done, second.done]);
		}
	});

	it("streams every PCM sample before stop, waits for the final tail and releases the private copy", async () => {
		const input = liveRecorder();
		const marker = file + ".stream";
		const denoise = [...node(`
			const fs = require("node:fs");
			const [source, mode, dest] = process.argv.slice(1);
			if (mode !== "--stream") process.exit(2);
			const chunks = [];
			process.stdin.on("data", chunk => {
				chunks.push(chunk);
				fs.writeFileSync(source + ".stream", "live");
			});
			process.stdin.on("end", () => {
				const header = fs.readFileSync(source).subarray(0, 44);
				const pcm = Buffer.concat(chunks);
				pcm.writeUInt16LE(123, 0);
				fs.writeFileSync(dest, Buffer.concat([header, pcm]));
			});
		`), file];
		const recorder = record(file, undefined, denoise);
		try {
			await waitForFile(marker);
			recorder.stop();
			const live = await recorder.done;
			if (!live) throw new Error("Missing live denoiser");
			const { path } = await live.ready;
			expect(readFileSync(file).equals(input)).toBe(true);
			input.writeUInt16LE(123, 44);
			expect(readFileSync(path).equals(input)).toBe(true);
			await live.dispose();
			expect(existsSync(path)).toBe(false);
		} finally {
			recorder.cancel();
			await recorder.done.catch(() => {});
		}
	});

	it("reaps a cancelled live worker without affecting another recording", async () => {
		liveRecorder();
		const marker = file + ".worker";
		const slow = [...node(`
			require("node:fs").writeFileSync(process.argv[1], String(process.pid));
			setInterval(() => {}, 1000);
		`), marker];
		const first = record(file, undefined, slow);
		const other = file + ".other";
		writeFileSync(other + ".source", wav());
		const second = record(other, undefined, slow);
		try {
			await waitForFile(marker);
			await waitForFile(other + ".ready");
			const pid = Number(readFileSync(marker, "utf8"));
			first.cancel();
			await expect(first.done).rejects.toMatchObject({ name: "AbortError" });
			expect(() => process.kill(pid, 0)).toThrow();
			expect(readdirSync(dir).some(x => x.startsWith("denoise-"))).toBe(false);
			second.stop();
			await expect(second.done).resolves.toBeUndefined();
			expect(durationSeconds(other)).toBe(0.1);
		} finally {
			first.cancel();
			second.cancel();
			await Promise.allSettled([first.done, second.done]);
		}
	});

	it("rejects partial output even after a clean live worker exit", async () => {
		liveRecorder();
		const short = file + ".short";
		writeFileSync(short, wav(16000, 1));
		const worker = [...node(`
			const fs = require("node:fs");
			process.stdin.on("end", () => fs.copyFileSync(process.argv[1], process.argv.at(-1)));
			process.stdin.resume();
		`), short];
		const recorder = record(file, undefined, worker);
		try {
			await waitForFile(file + ".ready");
			recorder.stop();
			const live = await recorder.done;
			if (!live) throw new Error("Missing live denoiser");
			await expect(live.ready).rejects.toThrow(/Incomplete denoised audio/);
			await live.dispose();
			expect(readdirSync(dir).some(x => x.startsWith("denoise-"))).toBe(false);
		} finally {
			recorder.cancel();
			await recorder.done.catch(() => {});
		}
	});

	it("retains a valid recording when the live worker exits early", async () => {
		liveRecorder();
		const recorder = record(file, undefined, node("process.exit(7)"));
		try {
			await waitForFile(file + ".ready");
			recorder.stop();
			const live = await recorder.done;
			if (!live) throw new Error("Missing live denoiser");
			await expect(live.ready).rejects.toThrow(/Denoising/);
			await live.dispose();
			expect(readdirSync(dir).some(x => x.startsWith("denoise-"))).toBe(false);
			expect(durationSeconds(file)).toBeGreaterThan(0);
		} finally {
			recorder.cancel();
			await recorder.done.catch(() => {});
		}
	});

	it("uses a private copy only for ASR and removes it even if ASR fails", async () => {
		const denoise = node(`
			const fs = require("node:fs");
			const pcm = fs.readFileSync(process.argv[1]);
			pcm.writeInt16LE(512, 44);
			fs.writeFileSync(process.argv[2], pcm);
		`);
		const asr = node('emit(String(require("node:fs").readFileSync(process.argv[1]).readInt16LE(44)))');
		await expect(transcribe(asr, file, controller.signal, denoise)).resolves.toBe("512");
		await expect(transcribe(node("process.exit(1)"), file, controller.signal, denoise)).rejects.toThrow(/Transcription/);
		expect(readFileSync(file)).toEqual(wav());
		expect(readdirSync(dir)).toHaveLength(1);
	});

	it("never uploads raw or partial audio if denoising fails", async () => {
		const request = vi.fn();
		vi.stubGlobal("fetch", request);
		vi.stubEnv("AZURE_SPEECH_KEY", "example");
		vi.stubEnv("AZURE_SPEECH_REGION", "test");
		const short = join(dir, "short.wav");
		writeFileSync(short, wav(16000, 10));
		const partial = [...node('require("node:fs").copyFileSync(process.argv[1], process.argv[3])'), short];
		await expect(transcribe({ provider: "azure" }, file, controller.signal, partial)).rejects.toThrow(/Incomplete/);
		await expect(transcribe({ provider: "azure" }, file, controller.signal, node("process.exit(1)"))).rejects.toThrow(/Denoising/);
		expect(request).not.toHaveBeenCalled();
		expect(readdirSync(dir)).toHaveLength(2);
	});

	it("cancels the worker, cleans up and releases the slot for another session", async () => {
		const slow = node(`
			require("node:fs").writeFileSync(process.argv[2], "partial");
			setInterval(() => {}, 1000);
		`);
		const first = transcribe(node('emit("unexpected")'), file, controller.signal, slow);
		const second = transcribe(node('emit("ok")'), file, new AbortController().signal);
		await vi.waitFor(() => expect(readdirSync(dir, { recursive: true })).toHaveLength(3));
		controller.abort();
		await expect(first).rejects.toMatchObject({ name: "AbortError" });
		await expect(second).resolves.toBe("ok");
		expect(readdirSync(dir)).toHaveLength(1);
	});
});

describe("online transcription", () => {
	const request = vi.fn<typeof fetch>();
	beforeEach(() => {
		vi.stubGlobal("fetch", request.mockReset());
		vi.stubEnv("AZURE_SPEECH_KEY", "example");
		vi.stubEnv("AZURE_SPEECH_REGION", "eastus");
		writeFileSync(file, wav());
	});

	it("splits at the ASR limit and joins ordered results without losing the tail", async () => {
		const service = { provider: "zai-coding-cn" as const, apiKey: "example", model: "glm-asr-2512" };
		writeFileSync(file, wav(16000, 16000 * 65));
		for (const text of ["一", "二", "三"]) request.mockResolvedValueOnce(Response.json({ text }));
		await expect(transcribe(service, file, controller.signal)).resolves.toBe("一\n二\n三");
		expect(request.mock.calls.map(([, init]) => {
			const blob = (init!.body as FormData).get("file") as File;
			return (blob.size - 44) / 32000;
		})).toEqual([30, 30, 5]);
	});

	// Hold responses so completion order and peak concurrency are independent of machine speed.
	function pendingChunks() {
		const replies: ((response: Response) => void)[] = [];
		const signals: AbortSignal[] = [];
		const audio = wav(16000, 16000 * 5);
		for (let i = 0; i < 5; i++) audio.writeInt16LE(i + 1, 44 + 32000 * i);
		writeFileSync(file, audio);
		request.mockImplementation((_, init) => new Promise<Response>((resolve, reject) => {
			const signal = init!.signal!;
			signals.push(signal);
			replies.push(resolve);
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		}));
		const service = { provider: "minimax-cn" as const, apiKey: "example", model: "asr-1.0", maxAudioSeconds: 1 };
		return { service, replies, signals };
	}

	it("defaults to three active chunks, refills a free slot and joins by audio order", async () => {
		const { service, replies } = pendingChunks();
		const result = transcribe(service, file, controller.signal);
		try {
			await vi.waitFor(() => expect(replies).toHaveLength(3));
			replies[1](Response.json({ text: "two" }));
			await vi.waitFor(() => expect(replies).toHaveLength(4));
			replies[3](Response.json({ text: "four" }));
			await vi.waitFor(() => expect(replies).toHaveLength(5));
			replies[4](Response.json({ text: "five" }));
			replies[2](Response.json({ text: " " }));
			replies[0](Response.json({ text: "one" }));
			await expect(result).resolves.toBe("one\ntwo\nfour\nfive");
			const samples = await Promise.all(request.mock.calls.map(async ([, init]) => {
				const part = (init!.body as FormData).get("file") as File;
				return Buffer.from(await part.arrayBuffer()).readInt16LE(44);
			}));
			expect(samples).toEqual([1, 2, 3, 4, 5]);
		} finally {
			controller.abort();
			await result.catch(() => {});
		}
	});

	it.each([1, 2])("honors a cap of %i and stops every active request on cancellation", async maxConcurrentChunks => {
		const { service, replies, signals } = pendingChunks();
		const result = transcribe({ ...service, maxConcurrentChunks }, file, controller.signal);
		await vi.waitFor(() => expect(replies).toHaveLength(maxConcurrentChunks));
		controller.abort();
		await expect(result).rejects.toMatchObject({ name: "AbortError" });
		expect(signals.every(s => s.aborted)).toBe(true);
		expect(request).toHaveBeenCalledTimes(maxConcurrentChunks);
	});

	it("aborts siblings on HTTP 429 and drops pending chunks without a retry", async () => {
		const { service, replies, signals } = pendingChunks();
		const result = transcribe(service, file, controller.signal);
		await vi.waitFor(() => expect(replies).toHaveLength(3));
		replies[1](new Response("private", { status: 429 }));
		await expect(result).rejects.toThrow(/429/);
		expect(signals[0].aborted).toBe(true);
		expect(signals[2].aborted).toBe(true);
		expect(request).toHaveBeenCalledTimes(3);
		expect(controller.signal.aborted).toBe(false);
	});

	it("stops on a failed or cancelled serial chunk without returning a partial transcript", async () => {
		const service = { provider: "deepseek" as const, apiKey: "example", maxAudioSeconds: 1, maxConcurrentChunks: 1 };
		writeFileSync(file, wav(16000, 48000));
		request.mockResolvedValueOnce(Response.json({ text: "partial" }))
			.mockResolvedValueOnce(new Response("fail", { status: 429 }));
		await expect(transcribe(service, file, controller.signal)).rejects.toThrow(/429/);
		expect(request).toHaveBeenCalledTimes(2);
		request.mockImplementationOnce(async () => {
			controller.abort();
			return Response.json({ text: "partial" });
		});
		await expect(transcribe(service, file, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
		expect(request).toHaveBeenCalledTimes(3);
	});

	it("rejects insecure destinations and missing credentials before sending", async () => {
		await expect(post("http://example.invalid", {}, "", controller.signal)).rejects.toThrow(/HTTPS/);
		vi.stubEnv("AZURE_SPEECH_KEY", "");
		await expect(transcribe({ provider: "azure" }, file, controller.signal)).rejects.toThrow(/AZURE_SPEECH_KEY/);
		expect(request).not.toHaveBeenCalled();
	});

	it("uses only the selected service and never includes response bodies or transport errors in the UI", async () => {
		request.mockResolvedValueOnce(new Response("private", { status: 403 }))
			.mockRejectedValueOnce(new Error("private"))
			.mockResolvedValueOnce(new Response("private".repeat(160000)))
			.mockResolvedValueOnce(Response.json({ combinedPhrases: [{ text: "  你好  " }] }));
		await expect(transcribe({ provider: "azure" }, file, controller.signal)).rejects.toThrow(/^Transcription failed \(HTTP 403\)\.$/);
		for (let i = 0; i < 2; i++) {
			await expect(transcribe({ provider: "azure" }, file, controller.signal)).rejects.toThrow(
				"Online transcription failed (azure). Check credentials and connection.",
			);
		}
		await expect(transcribe({ provider: "azure" }, file, controller.signal)).resolves.toBe("你好");
		expect(request).toHaveBeenCalledTimes(4);
		for (const [url, init] of request.mock.calls) {
			expect(String(url)).toMatch(/^https:\/\/eastus\.api\.cognitive\.microsoft\.com\//);
			expect(init?.redirect).toBe("error");
		}
	});

	it("cancels a stalled request, releases the next session and clears the timeout", async () => {
		const hang = (_: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
			init!.signal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
		});
		request.mockImplementationOnce(hang)
			.mockResolvedValueOnce(Response.json({ combinedPhrases: [{ text: "next" }] }))
			.mockImplementationOnce(hang);
		const first = transcribe({ provider: "azure" }, file, controller.signal);
		const next = new AbortController();
		const queued = transcribe({ provider: "azure" }, file, next.signal);
		await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
		controller.abort();
		await expect(first).rejects.toMatchObject({ name: "AbortError" });
		await expect(queued).resolves.toBe("next");
		vi.useFakeTimers();
		const timeout = expect(recognize({ provider: "azure" }, file, next.signal, 50)).rejects.toThrow(/timed out/);
		await vi.advanceTimersByTimeAsync(50);
		await timeout;
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("transcription", () => {
	it("passes arguments literally and accepts trimmed UTF-8", async () => {
		const literal = "中文 $(echo ignored)";
		const command = [...node('emit("  " + process.argv.slice(1).join("|") + "  ")'), literal];
		await expect(transcribe(command, file, controller.signal)).resolves.toBe(literal + "|" + file);
		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
	});

	it("discards failed output and keeps arguments, paths and stderr private", async () => {
		const cmd = [...node('emit("partial"); require("node:fs").writeSync(2, "secret"); process.exitCode = 17'), "token"];
		await expect(transcribe(cmd, file, controller.signal)).rejects.toThrow(/^Transcription failed \(exit 17\)\.$/);
		await expect(transcribe([join(dir, "secret")], file, controller.signal))
			.rejects.toThrow(new Error(`Could not start transcription. Run ${setupCommand} or check PI_AUDIO_INPUT_COMMAND.`));
		await expect(transcribe([], file, controller.signal)).rejects.toThrow(/Missing/);
		await expect(transcribe(node('emit("  ")'), file, controller.signal)).rejects.toThrow(/no text/);
	});

	it("rejects output over 128 KiB in bytes, including multi-byte text", async () => {
		const cmd = node('emit("音".repeat(44000))');
		await expect(transcribe(cmd, file, controller.signal)).rejects.toThrow(/128 KiB/);
	});

	it("removes a cancelled waiter, reaps an aborted child and then starts the next session", async () => {
		const first = transcribe(hang, file, controller.signal);
		await waitForFile(file);
		const pid = Number(readFileSync(file, "utf8"));
		const skipped = new AbortController();
		const cancelled = transcribe(hang, file + ".skipped", skipped.signal);
		vi.resetModules();
		const reloaded = await import("../src/audio/runtime.js");
		const next = new AbortController();
		const command = node(`
			try { process.kill(${pid}, 0); emit("overlap"); }
			catch { emit("reaped"); }
		`);
		const last = reloaded.transcribe(command, file, next.signal);
		skipped.abort();
		await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
		expect(getEventListeners(next.signal, "abort")).toHaveLength(1);
		controller.abort();
		await expect(first).rejects.toMatchObject({ name: "AbortError" });
		await expect(last).resolves.toBe("reaped");
		expect(existsSync(file + ".skipped")).toBe(false);
		expect(getEventListeners(next.signal, "abort")).toHaveLength(0);
		await expect(transcribe(hang, file, skipped.signal)).rejects.toMatchObject({ name: "AbortError" });
	});

	it("stops the wrapper and its child on cancellation", async () => {
		const worker = node(`
			require("node:fs").writeFileSync(process.argv[1], String(process.pid));
			setTimeout(() => process.exit(1), 8000);
		`);
		const wrapper = node(`
			const { spawn } = require("node:child_process");
			spawn(process.execPath, [...${JSON.stringify(worker.slice(1))}, process.argv[1]], { stdio: "ignore" });
		`);
		const result = transcribe(wrapper, file, controller.signal);
		try {
			await waitForFile(file);
			const pid = Number(readFileSync(file, "utf8"));
			expect(pid).toBeGreaterThan(0);
			expect(() => process.kill(pid, 0)).not.toThrow();
			controller.abort();
			await expect(result).rejects.toMatchObject({ name: "AbortError" });
			await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
		} finally {
			controller.abort();
			await result.catch(() => {});
		}
	});

	it("allows long local work until explicitly cancelled and releases the slot", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const stalled = transcribe(hang, file, controller.signal);
		await Promise.resolve();
		vi.advanceTimersByTime(24 * 60 * 60_000);
		expect(vi.getTimerCount()).toBe(0);
		controller.abort();
		await expect(stalled).rejects.toMatchObject({ name: "AbortError" });
		expect(vi.getTimerCount()).toBe(0);
		await expect(transcribe(node('emit("42")'), file, new AbortController().signal)).resolves.toBe("42");
		expect(vi.getTimerCount()).toBe(0);
	});
});
