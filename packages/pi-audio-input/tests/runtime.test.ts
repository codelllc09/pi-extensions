/** Exercise real child processes without opening a microphone or an audio sink. */
import { spawnSync } from "node:child_process";
import { getEventListeners } from "node:events";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convertAudio, durationSeconds, play, record, transcribe } from "../runtime.js";
import { watchWaveform } from "../wav.ts";

let dir: string;
let file: string;
let controller: AbortController;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-audio-runtime-"));
	file = join(dir, "a $(echo ignored).wav");
	controller = new AbortController();
});
afterEach(() => {
	controller.abort();
	vi.useRealTimers();
	vi.unstubAllEnvs();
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

function fakeTool(name: string, body: string) {
	vi.stubEnv("PATH", dir);
	writeFileSync(join(dir, name), [
		"#!" + process.execPath,
		'const fs = require("node:fs");',
		"const file = process.argv.at(-1);",
		body,
	].join("\n"), { mode: 0o700 });
}

const waitForFile = (path: string) => vi.waitFor(() => expect(existsSync(path)).toBe(true));
// Write to descriptors directly, even when Node cannot identify the sandbox's stdout socket.
const node = (script: string) => [process.execPath, "-e",
	'const emit = (s) => require("node:fs").writeFileSync(1, s);\n' + script, "--"];
const hang = node(`
	require("node:fs").writeFileSync(process.argv[1], String(process.pid));
	setInterval(() => {}, 1000);
`);

describe("recording and playback", () => {
	it.each([0, 1])("accepts a finalized WAV on explicit stop with pw-record exit %i", async (code) => {
		writeFileSync(file + ".source", wav());
		fakeTool("pw-record", `
			process.on("SIGINT", () => {
				fs.copyFileSync(file + ".source", file);
				process.exit(${code});
			});
			fs.writeFileSync(file + ".args", JSON.stringify(process.argv.slice(2)));
			setInterval(() => {}, 1000);
		`);
		const recorder = record(file);
		try {
			await waitForFile(file + ".args");
			expect(JSON.parse(readFileSync(file + ".args", "utf8"))).toEqual([
				"--rate=16000", "--channels=1", "--format=s16", "--container=wav", file,
			]);
			recorder.stop();
			recorder.stop();
			await recorder.done;
			expect(durationSeconds(file)).toBe(0.1);
		} finally {
			recorder.cancel();
		}
	});

	it("rejects unsolicited exit 1 even if there is a valid WAV", async () => {
		writeFileSync(file, wav());
		fakeTool("pw-record", "process.exit(1)");
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		await expect(record(file, vi.fn()).done).rejects.toThrow(/pw-record/);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("stops preview updates when recording is cancelled", async () => {
		fakeTool("pw-record", "setInterval(() => {}, 1000)");
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const recorder = record(file, vi.fn());
		expect(vi.getTimerCount()).toBe(1);
		recorder.cancel();
		await expect(recorder.done).rejects.toMatchObject({ name: "AbortError" });
		expect(vi.getTimerCount()).toBe(0);
	});

	it("cancels one recorder without affecting simultaneous playback", async () => {
		fakeTool("pw-record", "setInterval(() => {}, 1000)");
		fakeTool("pw-play", 'fs.writeFileSync(file, "playing"); setInterval(() => {}, 1000)');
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
		fakeTool("pw-record", `
			process.on("SIGINT", () => process.exit(0));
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
	it("rejects truncated or incorrectly formatted input", () => {
		for (const invalid of [wav().subarray(0, 16), wav().subarray(0, 44), wav(8000)]) {
			writeFileSync(file, invalid);
			expect(() => durationSeconds(file)).toThrow(/WAV/);
		}
	});

	const ffmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
	it.skipIf(ffmpeg.status !== 0)("converts 8 kHz to mono 16 kHz with FFmpeg and refuses to overwrite", async () => {
		const output = join(dir, "normalized.wav");
		writeFileSync(file, wav(8000));
		await convertAudio(file, output, controller.signal);
		expect(durationSeconds(output)).toBe(0.2);
		await expect(convertAudio(file, output, controller.signal)).rejects.toThrow(/ffmpeg/);
		expect(durationSeconds(output)).toBe(0.2);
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
			.rejects.toThrow(/^Could not start transcription\. Run backend\/setup.sh or check PI_AUDIO_INPUT_COMMAND\.$/);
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
		const reloaded = await import("../runtime.js");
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

	it("times out a stalled command and releases the slot and timer", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const stalled = transcribe(hang, file, controller.signal);
		await Promise.resolve();
		vi.advanceTimersByTime(120_000);
		await expect(stalled).rejects.toThrow(/timed out/);
		expect(vi.getTimerCount()).toBe(0);
		await expect(transcribe(node('emit("42")'), file, controller.signal)).resolves.toBe("42");
		expect(vi.getTimerCount()).toBe(0);
	});
});
