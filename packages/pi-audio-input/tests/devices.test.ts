/** DirectShow fixtures never access the user's physical devices. */
import { expect, it } from "vitest";
import { player, recorder, singleMicrophone } from "../src/audio/devices.ts";

const audio = '[dshow @ 00001] "麦克风 (USB & Headset)" (audio)\r\n';
const video = '[dshow @ 00002] "Webcam" (video)\r\n';
const alternative = '[dshow @ 00001]   Alternative name "@device_cm_1"\r\n';

it("selects the only audio device and rejects missing or ambiguous names", () => {
	expect(singleMicrophone(video + audio + alternative)).toBe("麦克风 (USB & Headset)");
	expect(() => singleMicrophone(video + alternative)).toThrow(/microphone/i);
	expect(() => singleMicrophone(audio + video + audio)).toThrow(/PI_AUDIO_INPUT_DEVICE/);
});

it("recognizes DirectShow devices under FFmpeg 9's input prefix", () => {
	const listing = [
		'[in#0 @ 00001] "Camera" (video)',
		'[in#0 @ 00001] "Other" (none)',
		'[in#0 @ 00001] "麦克风阵列 (USB)" (audio)',
		'[in#0 @ 00001]   Alternative name "@device_cm_1"',
	].join("\r\n");
	expect(singleMicrophone(listing)).toBe("麦克风阵列 (USB)");
	expect(() => singleMicrophone(listing + '\r\n[in#0 @ 00001] "Headset" (audio)')).toThrow(/PI_AUDIO_INPUT_DEVICE/);
});

it("preserves PipeWire commands and keeps DirectShow arguments literal", () => {
	const file = "audio & speech.wav";
	expect(recorder(file).command).toEqual(["pw-record", "--rate=16000", "--channels=1", "--format=s16", "--container=wav", file]);
	expect(player(file, "linux").command).toEqual(["pw-play", file]);
	const device = "麦克风 (USB & Headset)";
	expect(recorder(file, device).command).toEqual([
		"ffmpeg", "-hide_banner", "-loglevel", "error", "-nostats", "-stdin", "-n",
		"-f", "dshow", "-i", "audio=" + device, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
		"-threads", "1", "-flush_packets", "1", "-f", "wav", file,
	]);
	expect(player(file, "win32").command).toEqual(["ffplay", "-v", "error", "-nodisp", "-autoexit", "-protocol_whitelist", "file", file]);
});
