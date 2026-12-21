/** Capture all requests in memory. No account or external network is needed. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { baidu, doubao, tencent } from "../src/cloud/cloud-cn.ts";

const wav = Buffer.from("abc");
const signal = new AbortController().signal;
const send = vi.fn<typeof fetch>();

beforeEach(() => {
	vi.stubGlobal("fetch", send.mockReset());
	vi.stubEnv("DOUBAO_API_KEY", "example");
	vi.stubEnv("BAIDU_ACCESS_TOKEN", "example");
	vi.stubEnv("TENCENTCLOUD_SECRET_ID", "demo");
	vi.stubEnv("TENCENTCLOUD_SECRET_KEY", "example");
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

function request(url: string) {
	expect(send).toHaveBeenCalledTimes(1);
	const [endpoint, init] = send.mock.calls[0];
	expect(endpoint).toBe(url);
	expect(init).toMatchObject({ method: "POST", redirect: "error" });
	expect(init?.signal).toBe(signal);
	return { headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) };
}

it("submits the WAV inline to Doubao Flash and reads the final result", async () => {
	send.mockResolvedValue(Response.json({ result: { text: "测试" } }, {
		headers: { "X-Api-Status-Code": "20000000" },
	}));
	expect(await doubao(wav, signal)).toBe("测试");
	const { headers, body } = request("https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash");
	expect(headers.get("X-Api-Key")).toBe("example");
	expect(headers.get("X-Api-Resource-Id")).toBe("volc.bigasr.auc_turbo");
	expect(headers.get("X-Api-Request-Id")).toMatch(/^[\da-f-]{36}$/);
	expect(headers.get("X-Api-Sequence")).toBe("-1");
	expect(body.audio).toEqual({ format: "wav", data: "YWJj" });
	expect(body.request.model_name).toBe("bigmodel");
});

it("signs Tencent's inline WAV including its unencoded byte count", async () => {
	vi.spyOn(Date, "now").mockReturnValue(1704067200000);
	send.mockResolvedValue(Response.json({ Response: { Result: "测试" } }));
	expect(await tencent(wav, signal)).toBe("测试");
	const { headers, body } = request("https://asr.tencentcloudapi.com/");
	expect(body).toEqual({
		EngSerViceType: "16k_zh-PY", SourceType: 1, VoiceFormat: "wav", Data: "YWJj", DataLen: 3,
	});
	expect(headers.get("X-TC-Action")).toBe("SentenceRecognition");
	expect(headers.get("X-TC-Version")).toBe("2019-06-14");
	expect(headers.get("X-TC-Timestamp")).toBe("1704067200");
	expect(headers.get("Content-Type")).toBe("application/json; charset=utf-8");
	// Fixed test vector calculated separately with OpenSSL.
	expect(headers.get("Authorization")).toBe(
		"TC3-HMAC-SHA256 Credential=demo/2024-01-01/asr/tc3_request, SignedHeaders=content-type;host;x-tc-action, " +
		"Signature=7740434b058b1d1384d9fec1bcbd16633e5877b651cd439decaf158d025a2bf3",
	);
});

it("keeps Baidu credentials in the POST body and returns its top candidate", async () => {
	send.mockResolvedValue(Response.json({ err_no: 0, result: ["测试", "候选"] }));
	expect(await baidu(wav, signal)).toBe("测试");
	const { body } = request("https://vop.baidu.com/pro_api");
	expect(body).toEqual({
		token: "example", cuid: expect.any(String), dev_pid: 80001,
		format: "wav", rate: 16000, channel: 1, len: 3, speech: "YWJj",
	});
});

it("rejects service errors even on HTTP 200 without echoing partial results", async () => {
	send.mockResolvedValueOnce(Response.json({ result: { text: "private" } }, { headers: { "X-Api-Status-Code": "1" } }))
		.mockResolvedValueOnce(Response.json({ Response: { Error: { Message: "private" }, Result: "private" } }))
		.mockResolvedValueOnce(Response.json({ err_no: 2000, result: ["private"] }));
	await expect(doubao(wav, signal)).rejects.toThrow(/^Doubao transcription failed\.$/);
	await expect(tencent(wav, signal)).rejects.toThrow(/^Tencent Cloud transcription failed\.$/);
	await expect(baidu(wav, signal)).rejects.toThrow(/^Baidu transcription failed\.$/);
});
