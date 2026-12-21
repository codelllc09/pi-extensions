/** Send a normalized WAV to iFlytek Chinese/English dictation V2.0 as paced PCM frames. */
import type { Service } from "../config/providers.ts";
import { createHmac } from "node:crypto";
import { required } from "./cloud-http.ts";

export async function xfyun(wav: Buffer, signal: AbortSignal, service: Partial<Service> = {}): Promise<string> {
	signal.throwIfAborted();
	const appId = required("XFYUN_APP_ID", service.appId);
	const socket = new WebSocket(signedUrl(service));
	const pcm = wav.subarray(44);
	return new Promise((resolve, reject) => {
		let timer: NodeJS.Timeout | undefined;
		let offset = 0;
		let seq = 0;
		let text = "";
		socket.onopen = send;
		socket.onerror = socket.onclose = fail;
		socket.onmessage = ({ data }) => {
			try {
				const { header, payload } = JSON.parse(data);
				if (header.code !== 0 || ![0, 1, 2].includes(header.status)) return fail();
				if (payload?.result) {
					// Dynamic partial corrections are off, so each returned segment is final.
					const result = JSON.parse(Buffer.from(payload.result.text, "base64").toString("utf8"));
					if (result.ret != null && result.ret !== 0) return fail();
					for (const word of result.ws) {
						if (typeof word.cw[0].w !== "string") return fail();
						text += word.cw[0].w;
					}
				}
				if (header.status === 2) {
					if (offset < pcm.length) return fail();
					close();
					resolve(text);
				}
			} catch {
				fail();
			}
		};
		signal.addEventListener("abort", cancel, { once: true });

		function send() {
			const chunk = pcm.subarray(offset, offset + 1024);
			const status = chunk.length === 0 ? 2 : offset === 0 ? 0 : 1;
			const audio = {
				encoding: "raw", sample_rate: 16000, channels: 1, bit_depth: 16,
				seq: ++seq, status, audio: chunk.toString("base64"),
			};
			try {
				socket.send(JSON.stringify({
					header: { app_id: appId, status },
					parameter: status === 0 ? { iat: {
						domain: "spark_asr_v2", language: "zh_cn", accent: "mandarin",
						bos: 60000, eos: 60000, result: { encoding: "utf8", compress: "raw", format: "json" },
					} } : undefined,
					payload: { audio },
				}));
				offset += chunk.length;
				if (status !== 2) timer = setTimeout(send, 40);
			} catch {
				fail();
			}
		}
		function close() {
			clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
			socket.onopen = socket.onerror = socket.onmessage = socket.onclose = null;
			socket.close();
		}
		function cancel() {
			close();
			reject(signal.reason);
		}
		function fail() {
			close();
			reject(new Error("iFlytek dictation failed."));
		}
	});
}

function signedUrl(service: Partial<Service>): string {
	const url = new URL("wss://iat.cn-huabei-1.xf-yun.com/v1");
	const key = required("XFYUN_API_KEY", service.apiKey);
	const date = new Date().toUTCString();
	const request = `host: ${url.host}\ndate: ${date}\nGET ${url.pathname} HTTP/1.1`;
	const signature = createHmac("sha256", required("XFYUN_API_SECRET", service.apiSecret)).update(request).digest("base64");
	const auth = `api_key="${key}", algorithm="hmac-sha256", headers="host date request-line", signature="${signature}"`;
	url.search = new URLSearchParams({ host: url.host, date, authorization: Buffer.from(auth).toString("base64") }).toString();
	return url.href;
}
