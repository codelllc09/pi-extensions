/** Choose hardware only when recording starts. Device names and paths stay literal argv entries. */
import { execFile } from "node:child_process";

export function recorder(file: string, device?: string) {
	if (!device) return {
		tool: "pw-record" as const,
		command: ["pw-record", "--rate=16000", "--channels=1", "--format=s16", "--container=wav", file],
	};
	return {
		tool: "FFmpeg recording" as const,
		command: [
			"ffmpeg", "-hide_banner", "-loglevel", "error", "-nostats", "-stdin", "-n",
			"-f", "dshow", "-i", "audio=" + device, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
			"-threads", "1", "-flush_packets", "1", "-f", "wav", file,
		],
	};
}

export function player(file: string, platform = process.platform) {
	if (platform !== "win32") return { tool: "pw-play" as const, command: ["pw-play", file] };
	return {
		tool: "ffplay" as const,
		command: ["ffplay", "-v", "error", "-nodisp", "-autoexit", "-protocol_whitelist", "file", file],
	};
}

export async function detectMicrophone(signal: AbortSignal) {
	const listing = await new Promise<string>((resolve, reject) => {
		execFile("ffmpeg", ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
			{ signal, timeout: 5000, windowsHide: true, encoding: "utf8" }, (error, _, stderr) => {
				// FFmpeg prints the list on stderr and typically exits with a nonzero status.
				if (signal.aborted) reject(signal.reason);
				else if (error && (error.killed || typeof error.code !== "number")) {
					reject(new Error("Could not list microphones. Check FFmpeg and DirectShow."));
				} else resolve(stderr);
			});
	});
	return singleMicrophone(listing);
}

export function singleMicrophone(listing: string) {
	// FFmpeg 9 can log the DirectShow list under the input index instead of the demuxer name.
	const devices = [...listing.matchAll(/^\[(?:dshow|in#\d+) @[^\]]+\]\s+"(.+)"\s+\(audio\)\s*$/gm)];
	if (!devices.length) throw new Error("No microphone found. Check DirectShow and Windows microphone access.");
	if (devices.length > 1) throw new Error("Multiple microphones found. Set PI_AUDIO_INPUT_DEVICE to a DirectShow device name.");
	return devices[0][1];
}
