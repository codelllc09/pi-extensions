/** Check the wire protocol and socket lifetime without contacting iFlytek. */
import { createHmac } from "node:crypto";
import { getEventListeners } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { xfyun } from "../src/cloud/cloud-xfyun.ts";

let socket: FakeSocket;
class FakeSocket {
	onopen!: () => void;
	onclose!: () => void;
	onmessage!: (event: { data: string }) => void;
	send = vi.fn((_data: string) => {});
	close = vi.fn();
	constructor(readonly url: string) { socket = this; }

	reply(status: number, word: string, ret = 0) {
		const body = JSON.stringify({ ret, ws: [{ cw: [{ w: word }] }] });
		const text = Buffer.from(body).toString("base64");
		this.onmessage({ data: JSON.stringify({ header: { code: 0, status }, payload: { result: { text } } }) });
	}
}

const wav = Buffer.concat([Buffer.alloc(44), Buffer.alloc(1056, 7)]);
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("WebSocket", FakeSocket);
	vi.stubEnv("XFYUN_APP_ID", "test-app");
	vi.stubEnv("XFYUN_API_KEY", "test-key");
	vi.stubEnv("XFYUN_API_SECRET", "test-secret");
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

it("signs the request, streams only PCM and waits for the final response", async () => {
	const { signal } = new AbortController();
	const result = xfyun(wav, signal);
	const url = new URL(socket.url);
	expect(url.origin + url.pathname).toBe("wss://iat.cn-huabei-1.xf-yun.com/v1");
	expect(url.searchParams.get("host")).toBe(url.host);
	const date = new Date().toUTCString();
	expect(url.searchParams.get("date")).toBe(date);
	const signature = createHmac("sha256", "test-secret")
		.update(`host: iat.cn-huabei-1.xf-yun.com\ndate: ${date}\nGET /v1 HTTP/1.1`).digest("base64");
	expect(Buffer.from(url.searchParams.get("authorization")!, "base64").toString()).toBe(
		`api_key="test-key", algorithm="hmac-sha256", headers="host date request-line", signature="${signature}"`,
	);
	socket.onopen();
	socket.onmessage({ data: '{"header":{"status":0,"code":0}}' });
	vi.advanceTimersByTime(39);
	expect(socket.send).toHaveBeenCalledTimes(1);
	vi.advanceTimersByTime(41);
	const frames = socket.send.mock.calls.map(([data]) => JSON.parse(data));
	expect(frames[0].header.app_id).toBe("test-app");
	expect(frames[0].parameter.iat.domain).toBe("spark_asr_v2");
	expect(frames[1].parameter).toBeUndefined();
	expect(frames.map(f => f.header.status)).toEqual([0, 1, 2]);
	expect(frames.map(f => f.payload.audio.seq)).toEqual([1, 2, 3]);
	expect(frames.map(f => f.payload.audio.audio)).toEqual([
		wav.subarray(44, 1068).toString("base64"), wav.subarray(1068).toString("base64"), "",
	]);
	socket.reply(1, "测试");
	socket.reply(2, " Pi");
	await expect(result).resolves.toBe("测试 Pi");
	expect(socket.close).toHaveBeenCalledTimes(1);
	expect(getEventListeners(signal, "abort")).toHaveLength(0);
});

it.each(["close", "early final", "service error", "invalid data"])("discards partial text on %s", async (failure) => {
	const result = xfyun(wav, new AbortController().signal);
	socket.onopen();
	socket.reply(1, "partial");
	if (failure === "close") socket.onclose();
	if (failure === "early final") socket.reply(2, "partial");
	if (failure === "service error") socket.reply(1, "private", 101);
	if (failure === "invalid data") socket.onmessage({ data: "private" });
	await expect(result).rejects.toThrow(/^iFlytek dictation failed\.$/);
	expect(socket.close).toHaveBeenCalledTimes(1);
	expect(vi.getTimerCount()).toBe(0);
});

it("cancels one stream without interrupting another", async () => {
	const first = new AbortController();
	const cancelled = xfyun(wav, first.signal);
	const other = socket;
	other.onopen();
	const active = xfyun(wav, new AbortController().signal);
	socket.onopen();
	first.abort();
	await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
	vi.advanceTimersByTime(80);
	expect(other.send).toHaveBeenCalledTimes(1);
	expect(other.close).toHaveBeenCalledTimes(1);
	socket.reply(2, "second");
	await expect(active).resolves.toBe("second");
	expect(vi.getTimerCount()).toBe(0);
});
