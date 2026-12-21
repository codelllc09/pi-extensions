/** Single-request recognition. Only send the normalized WAV, never a file URL. */
import type { Service } from "../config/providers.ts";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { CloudError, post, required } from "./cloud-http.ts";

const json = "application/json; charset=utf-8";

export async function doubao(wav: Buffer, signal: AbortSignal, service: Partial<Service> = {}): Promise<string> {
	const url = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash";
	const { data, headers } = await post(url, {
		"Content-Type": json,
		"X-Api-Key": required("DOUBAO_API_KEY", service.apiKey),
		"X-Api-Resource-Id": "volc.bigasr.auc_turbo",
		"X-Api-Request-Id": randomUUID(),
		"X-Api-Sequence": "-1",
	}, JSON.stringify({
		audio: { format: "wav", data: wav.toString("base64") },
		request: { model_name: "bigmodel", enable_punc: true },
	}), signal);
	if (headers.get("X-Api-Status-Code") !== "20000000" || typeof data?.result?.text !== "string") {
		throw new CloudError("Doubao transcription failed.");
	}
	return data.result.text;
}

export async function tencent(wav: Buffer, signal: AbortSignal, service: Partial<Service> = {}): Promise<string> {
	const host = "asr.tencentcloudapi.com";
	const action = "SentenceRecognition";
	const id = required("TENCENTCLOUD_SECRET_ID", service.secretId);
	const key = required("TENCENTCLOUD_SECRET_KEY", service.apiKey);
	const body = JSON.stringify({
		EngSerViceType: "16k_zh-PY", SourceType: 1, VoiceFormat: "wav",
		Data: wav.toString("base64"), DataLen: wav.length,
	});

	// TC3 signs the exact body and a lower-case, sorted list of headers.
	const now = Date.now();
	const timestamp = Math.floor(now / 1000).toString();
	const date = new Date(now).toISOString().slice(0, 10);
	const scope = date + "/asr/tc3_request";
	const signed = "content-type;host;x-tc-action";
	const sha = (text: string) => createHash("sha256").update(text).digest("hex");
	const hmac = (secret: string | Buffer, text: string) => createHmac("sha256", secret).update(text).digest();
	const canonical = [
		"POST", "/", "", "content-type:" + json, "host:" + host, "x-tc-action:" + action.toLowerCase(),
		"", signed, sha(body),
	].join("\n");
	const dateKey = hmac("TC3" + key, date);
	const signingKey = hmac(hmac(dateKey, "asr"), "tc3_request");
	const signature = hmac(signingKey, ["TC3-HMAC-SHA256", timestamp, scope, sha(canonical)].join("\n"));
	const { data } = await post("https://" + host + "/", {
		"Content-Type": json,
		"X-TC-Action": action,
		"X-TC-Version": "2019-06-14",
		"X-TC-Timestamp": timestamp,
		Authorization: `TC3-HMAC-SHA256 Credential=${id}/${scope}, SignedHeaders=${signed}, ` +
			`Signature=${signature.toString("hex")}`,
	}, body, signal);
	if (data?.Response?.Error || typeof data?.Response?.Result !== "string") {
		throw new CloudError("Tencent Cloud transcription failed.");
	}
	return data.Response.Result;
}

// Baidu requires a client ID. Use a process-local pseudonym instead of a hardware identifier.
const cuid = randomUUID();

export async function baidu(wav: Buffer, signal: AbortSignal, service: Partial<Service> = {}): Promise<string> {
	const { data } = await post("https://vop.baidu.com/pro_api", { "Content-Type": json }, JSON.stringify({
		token: required("BAIDU_ACCESS_TOKEN", service.apiKey), cuid, dev_pid: 80001,
		format: "wav", rate: 16000, channel: 1, len: wav.length, speech: wav.toString("base64"),
	}), signal);
	if (data?.err_no !== 0 || !Array.isArray(data.result) || typeof data.result[0] !== "string") {
		throw new CloudError("Baidu transcription failed.");
	}
	return data.result[0];
}
