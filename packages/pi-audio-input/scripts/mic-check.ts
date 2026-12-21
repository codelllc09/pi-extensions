/** Local paired microphone test. Nothing is sent to Pi or to a configured provider. */
import { execFile } from "node:child_process";
import { accessSync, constants, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { promisify } from "node:util";
import { backendDir as backend, backendPython } from "../src/config/local.ts";
import { privateDirectory } from "../src/private.ts";
import { record, transcribe } from "../src/audio/runtime.ts";

const prompt = "请在这个函数里添加一个参数，保留原来的逻辑，然后运行测试。";
const run = promisify(execFile);
const local = [backendPython(), "-I", "-B", join(backend, "transcribe.py")];
const notch = "bandreject=frequency=100:width_type=q:width=15:precision=f64";
const gain = "volume=12dB";
const variants = [
	["Original", ""], ["Gain +12 dB", gain], ["100 Hz notch", notch], ["Notch + gain", notch + "," + gain],
];

async function main() {
	if (!process.stdin.isTTY) {
		console.error("Run the microphone check in an interactive terminal.");
		process.exitCode = 1;
		return;
	}
	accessSync(local[0], constants.X_OK);
	accessSync(join(backend, "model/paraformer-small/model.int8.onnx"), constants.R_OK);
	accessSync(join(backend, "model/paraformer-small/tokens.txt"), constants.R_OK);
	if (process.platform !== "win32") await run("pw-record", ["--version"]);
	await run("ffmpeg", ["-version"]);
	const ui = createInterface({ input: process.stdin, output: process.stdout });
	const controller = new AbortController();
	const { signal } = controller;
	const abort = () => controller.abort();
	ui.on("SIGINT", abort);
	ui.on("close", abort);
	process.on("SIGINT", abort);
	process.on("SIGTERM", abort);
	process.on("SIGHUP", abort);
	try {
		console.log("Offline · 两轮朗读，每次录音 10 秒。只显示分数，临时录音自动清理。Ctrl+C 退出。");
		console.log("Read aloud · " + prompt);
		const results = [];
		for (const label of ["Normal · 正常音量", "Soft · 小声"]) {
			const answer = await ui.question("\n" + label + " ｜ 回车开始录音，输入 q 退出 ", { signal });
			if (answer.trim()) return;
			signal.throwIfAborted();
			const dir = privateDirectory(join(tmpdir(), "pi-mic-check-"));
			try {
				const file = join(dir, "mic.wav");
				console.log("● REC · " + prompt);
				await capture(file, signal);
				console.log("Stopped · 录音已停止，正在离线对比…");
				const row: Record<string, string> = { Volume: label.split(" ")[0] };
				for (const [name, filter] of variants) {
					signal.throwIfAborted();
					const input = filter ? join(dir, name + ".wav") : file;
					if (filter) {
						await run("ffmpeg", [
							"-nostdin", "-v", "error", "-xerror", "-n", "-threads", "1", "-filter_threads", "1",
							"-protocol_whitelist", "file", "-i", file, "-af", filter, "-c:a", "pcm_s16le", input,
						], { signal, timeout: 10_000 });
					}
					const text = await transcribe(local, input, signal).catch(error => {
						if (error.message === "Transcription returned no text.") return "";
						throw error;
					});
					const score = compare(prompt, text);
					row[name] = text ? `${score.errors}/${score.length}` : "No speech";
				}
				results.push(row);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
			console.log("Errors / characters · 差异数 / 参考字数，越低越好");
			console.table(results);
		}
	} catch (error) {
		if (!signal.aborted) throw error;
		console.log("\nCancelled · 已取消");
	} finally {
		ui.close();
		process.off("SIGINT", abort);
		process.off("SIGTERM", abort);
		process.off("SIGHUP", abort);
	}
}

export async function capture(file: string, signal: AbortSignal) {
	signal.throwIfAborted();
	const mic = record(file);
	const timer = setTimeout(mic.stop, 10_000);
	signal.addEventListener("abort", mic.cancel, { once: true });
	try {
		await mic.done;
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", mic.cancel);
	}
}

/** Character edit distance, counting each unknown span as one placeholder. */
export function compare(reference: string, actual: string) {
	const normalize = (text: string) => Array.from(text.normalize("NFKC").toLowerCase()
		.replaceAll("[听不清]", "�").replace(/[^\p{L}\p{N}�]/gu, ""));
	const ref = normalize(reference);
	let row = Array.from({ length: ref.length + 1 }, (_, i) => i);
	for (const c of normalize(actual)) {
		const next = [row[0] + 1];
		for (let i = 0; i < ref.length; i++) {
			next.push(Math.min(next[i] + 1, row[i + 1] + 1, row[i] + Number(c !== ref[i])));
		}
		row = next;
	}
	return { errors: row[ref.length], length: ref.length };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
	main().catch(error => {
		console.error("Mic check failed. Check audio tools and the local model.", error.code ?? error.name);
		process.exitCode = 1;
	});
}
