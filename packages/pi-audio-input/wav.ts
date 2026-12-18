/** Monitor the recorder's growing WAV without a second capture stream. */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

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

/** Rebuild a minimal WAV so imported metadata and trailing data never leave the device. */
export function uploadWav(file: string): Buffer {
	const fd = openSync(file, "r");
	try {
		const { offset, bytes } = pcmData(fd, fstatSync(fd).size, false);
		if (bytes > 60 * BYTES_PER_SECOND) throw new Error("Online transcription accepts clips up to 60 seconds.");
		const wav = Buffer.alloc(44 + bytes);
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
		if (readSync(fd, wav, 44, bytes, offset) !== bytes) throw new Error("Incomplete WAV audio.");
		return wav;
	} finally {
		closeSync(fd);
	}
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
