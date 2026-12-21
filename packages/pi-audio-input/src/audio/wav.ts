/** Monitor the recorder's growing WAV without a second capture stream. */
import { closeSync, fstatSync, openAsBlob, openSync, readSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { Limits } from "../config/catalog.ts";

const BYTES_PER_SECOND = 16000 * 2;
const BLOCK = BYTES_PER_SECOND / 20; // One column per 50 ms.
export const WAVE_COLUMNS = 64;

export interface Waveform {
	levels: readonly number[];
	seconds: number;
}

export function watchWaveform(file: string, update: (frame: Waveform) => void) {
	const scratch = Buffer.allocUnsafe(4 * BLOCK);
	let fd: number | undefined;
	let start: number | undefined;
	let position = 0;
	let levels: number[] = [];
	const timer = setInterval(() => {
		try {
			fd ??= openSync(file, "r");
			const size = fstatSync(fd).size;
			start ??= pcmData(fd, size, true).offset;
			const end = size - start - (size - start) % BLOCK;
			if (end <= position) return;

			// Skip old samples after a slow render instead of replaying a backlog.
			const from = Math.max(position, end - scratch.length);
			const bytes = readSync(fd, scratch, 0, end - from, start + from);
			if (bytes !== end - from) return;
			levels = levels.slice(Math.max(0, levels.length + bytes / BLOCK - WAVE_COLUMNS));
			for (let i = 0; i < bytes; i += BLOCK) levels.push(level(scratch, i));
			position = end;
		} catch {
			// The file or header may still be missing. Validate on final close.
			return;
		}
		update({ levels, seconds: Math.floor(position / BYTES_PER_SECOND) });
	}, 100);
	timer.unref();
	return () => {
		clearInterval(timer);
		if (fd !== undefined) closeSync(fd);
	};
}

// Compress RMS amplitude so quiet syllables stay visible between louder peaks.
function level(pcm: Buffer, offset: number): number {
	let sum = 0;
	for (let i = offset; i < offset + BLOCK; i += 2) {
		const sample = pcm.readInt16LE(i);
		sum += sample * sample;
	}
	const rms = Math.sqrt(sum / (BLOCK / 2)) / 32768;
	const index = Math.floor(12 * Math.sqrt(rms));
	return Math.min(index, 7);
}

export function durationSeconds(file: string): number {
	const fd = openSync(file, "r");
	try {
		return pcmData(fd, fstatSync(fd).size, false).bytes / BYTES_PER_SECOND;
	} finally {
		closeSync(fd);
	}
}

/** Follow the recorder on disk. A slow worker can catch up without dropping samples or buffering the clip. */
export async function* recordingPcm(file: string, stopped: Promise<void>, signal: AbortSignal) {
	let finished = false;
	stopped.then(() => { finished = true; }, () => { finished = true; });
	let fd: number | undefined;
	let offset: number | undefined;
	let sent = 0;
	try {
		for (;;) {
			signal.throwIfAborted();
			const final = finished;
			if (final) await stopped;
			let data;
			try {
				fd ??= openSync(file, "r");
				data = pcmData(fd, fstatSync(fd).size, !final);
			} catch (error) {
				if (final) throw error;
				// The recorder can still be creating the file or writing its header.
				await delay(80, undefined, { signal });
				continue;
			}
			offset ??= data.offset;
			if (offset !== data.offset || sent > data.bytes) throw new Error("Recording changed during denoising.");
			const end = data.bytes - data.bytes % 2;
			while (sent < end) {
				signal.throwIfAborted();
				const chunk = Buffer.allocUnsafe(Math.min(end - sent, 32 * 1024));
				if (readSync(fd, chunk, 0, chunk.length, offset + sent) !== chunk.length) {
					throw new Error("Incomplete recording.");
				}
				sent += chunk.length;
				yield chunk;
			}
			// Only the finalized WAV header authorizes EOF, including a partial last frame.
			if (final) return;
			await delay(80, undefined, { signal });
		}
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** Read one request at a time. Only whole PCM samples leave the device, without metadata. */
export async function* uploadChunks(file: string, limits: Limits): AsyncGenerator<Blob> {
	const max = Math.min((limits.maxAudioSeconds ?? Infinity) * BYTES_PER_SECOND,
		(limits.maxAudioBytes ?? Infinity) - 44, 0xffffffff - 44);
	const capacity = Math.floor(max / 2) * 2;
	if (!(capacity > 0)) throw new Error("Invalid ASR chunk size.");
	const fd = openSync(file, "r");
	let pcm;
	try {
		pcm = pcmData(fd, fstatSync(fd).size, false);
	} finally {
		closeSync(fd);
	}
	const audio = await openAsBlob(file);
	for (let start = 0; start < pcm.bytes;) {
		const remaining = pcm.bytes - start;
		let count = Math.min(remaining, capacity);
		// Share the last two chunks if the tail would be shorter than a second.
		if (remaining > count && remaining - count < Math.min(BYTES_PER_SECOND, count)) {
			count = Math.ceil(remaining / 4) * 2;
		}
		const offset = pcm.offset + start;
		const slice = audio.slice(offset, offset + count);
		if (slice.size !== count) throw new Error("Incomplete WAV audio.");
		yield new Blob([wavHeader(count), slice], { type: "audio/wav" });
		start += count;
	}
}

function wavHeader(bytes: number) {
	const wav = Buffer.alloc(44);
	wav.write("RIFF");
	wav.writeUInt32LE(36 + bytes, 4);
	wav.write("WAVEfmt ", 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(16000, 24);
	wav.writeUInt32LE(BYTES_PER_SECOND, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write("data", 36);
	wav.writeUInt32LE(bytes, 40);
	return wav;
}

/** Only read chunk headers and the PCM format. Live RIFF sizes aren't final yet. */
function pcmData(fd: number, size: number, live: boolean) {
	const buf = Buffer.alloc(16);
	const read = (at: number, bytes: number) => readSync(fd, buf, 0, bytes, at) === bytes;
	const invalid = () => new Error("Expected non-empty 16 kHz mono PCM16 WAV audio.");
	if (!read(0, 12) || buf.toString("latin1", 0, 4) !== "RIFF" ||
		buf.toString("latin1", 8, 12) !== "WAVE" || (!live && buf.readUInt32LE(4) + 8 !== size)) throw invalid();
	let pcm = false;
	for (let pos = 12; pos + 8 <= size; ) {
		if (!read(pos, 8)) throw invalid();
		const name = buf.toString("latin1", 0, 4);
		const bytes = buf.readUInt32LE(4);
		pos += 8;
		if (name === "data" && pcm && live) return { offset: pos, bytes: size - pos };
		if (pos + bytes > size) throw invalid();
		if (name === "fmt ") {
			pcm = bytes >= 16 && read(pos, 16) && buf.readUInt16LE(0) === 1 &&
				buf.readUInt16LE(2) === 1 && buf.readUInt32LE(4) === 16000 &&
				buf.readUInt32LE(8) === 32000 && buf.readUInt16LE(12) === 2 && buf.readUInt16LE(14) === 16;
		}
		if (name === "data" && pcm && bytes > 0 && bytes % 2 === 0) return { offset: pos, bytes };
		pos += bytes + (bytes % 2);
	}
	throw invalid();
}
