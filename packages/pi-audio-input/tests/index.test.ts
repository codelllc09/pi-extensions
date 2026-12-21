import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { initTheme, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Component, type TuiMouseEvent, rgbColor, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { expectPrivate } from "./private.ts";
import audioInput from "../index.ts";
import { type Config, getConfig } from "../src/config/config.ts";
import { RateLimitError } from "../src/cloud/cloud-http.ts";
import { convertAudio, play, record, transcribe, type LiveAudio } from "../src/audio/runtime.ts";
import { WAVE_STYLES } from "../src/audio/waveform.ts";

vi.mock("../src/config/config.ts", () => ({ getConfig: vi.fn() }));
vi.mock("../src/audio/runtime.ts", () => ({
	record: vi.fn(), play: vi.fn(), convertAudio: vi.fn(), transcribe: vi.fn(),
	durationSeconds: (path: string) => {
		if (!path.endsWith(".wav")) throw new Error("Not a PCM WAV");
		return 1.25;
	},
}));

let root: string;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const cancelled = () => new DOMException("Cancelled", "AbortError");
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
	return { promise, resolve, reject };
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pi-audio-input-test-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", root);
	vi.stubEnv("PI_AUDIO_INPUT_COMMAND", undefined);
	vi.mocked(record).mockImplementation((file) => {
		writeFileSync(file, "recording");
		const { promise, resolve, reject } = deferred<void>();
		return { stop: vi.fn(resolve), cancel: vi.fn(() => reject(cancelled())), done: promise };
	});
	vi.mocked(convertAudio).mockImplementation(async (_, output) => writeFileSync(output, "converted"));
	vi.mocked(transcribe).mockResolvedValue("请修改这个函数");
	vi.mocked(play).mockImplementation(async (_, signal) => new Promise((_, reject) => {
		signal.addEventListener("abort", () => reject(cancelled()));
	}));
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetAllMocks();
	rmSync(root, { recursive: true, force: true });
});

function host(mode: Config["mode"] = "auto", waveform: Config["waveform"] = "dots", backend: Config["backend"] = ["local-asr"]) {
	vi.mocked(getConfig).mockReturnValue({
		mode, waveform, directory: root, backend, shortcut: "f5", manageShortcut: "f6", denoiser: ["denoise"],
		transcriber: "Test ASR",
	});
	const hooks: Record<string, (...args: any[]) => any> = {};
	const keys: Record<string, () => Promise<void>> = {};
	let attach: (args: string) => Promise<void>;
	let asr: (args: string) => Promise<void>;
	let widget: Component | undefined;
	let draft = "";
	const listeners = new Set<(data: string) => unknown>();
	const ui = {
		getEditorText: () => draft,
		setEditorText: (value: string) => { draft = value; },
		pasteToEditor: (value: string) => { draft += value; },
		input: vi.fn(), select: vi.fn(), editor: vi.fn(), notify: vi.fn(), custom: vi.fn(),
		onTerminalInput(handler: (data: string) => unknown) {
			listeners.add(handler);
			return () => listeners.delete(handler);
		},
		setWidget(_: string, factory: Function | undefined, options: unknown) {
			if (factory) expect(options).toEqual({ placement: "aboveEditor" });
			widget = factory?.({ requestRender() {} }, {
				colors: { border: rgbColor(80, 160, 210), text: rgbColor(224, 224, 224), borderMuted: rgbColor(90, 90, 90) },
				fg: (_: string, text: string) => text,
				style: (text: string) => text,
			});
		},
	};
	audioInput({
		on: (name: string, handler: () => void) => { hooks[name] = handler; },
		registerShortcut: (key: string, options: { handler: () => Promise<void> }) => { keys[key] = options.handler; },
		registerCommand: (name: string, options: { handler: typeof attach }) => {
			if (name === "asr") asr = options.handler;
			else {
				expect(name).toBe("audio");
				attach = options.handler;
			}
		},
	} as unknown as ExtensionAPI);
	return {
		ui, listeners,
		start: (mode = "tui", modelRegistry?: unknown) => hooks.session_start({}, { mode, ui, cwd: root, modelRegistry }),
		close: () => hooks.session_shutdown(),
		attach: (path: string) => attach(path),
		asr: (query = "") => asr(query),
		toggle: keys.f5,
		capture: async () => {
			const pending = keys.f5();
			await keys.f5();
			await pending;
			await tick();
		},
		manage: async (...choices: string[]) => {
			for (const choice of choices) ui.select.mockImplementationOnce((_, options) => {
				expect(options).toContain(choice);
				return choice;
			});
			await keys.f6();
			await tick();
		},
		render: (width = 80) => widget?.render(width),
		click: (x: number, y = 0) => widget?.handleMouse?.({ type: "click", button: "left", x, y } as TuiMouseEvent),
		input: (text: string, source = "interactive") => hooks.input({ text, source }),
		// Pi clears the submitted draft before running extension input handlers.
		enter: () => {
			const text = draft;
			ui.setEditorText("");
			return hooks.input({ text, source: "interactive" });
		},
		promptStart: () => hooks.ui_prompt_start({ type: "ui_prompt_start", reason: "ui_prompt", kind: "select" }),
		promptEnd: () => hooks.ui_prompt_end({ type: "ui_prompt_end", reason: "ui_prompt", kind: "select" }),
	};
}

it("keeps queued recordings local after a switch and uses the new source for later requests", async () => {
	vi.stubEnv("DEEPSEEK_API_KEY", "example");
	const h = host();
	await h.start();
	const pending = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(pending.promise);
	await h.capture();
	await h.capture();
	const next = { ...getConfig(), backend: { provider: "deepseek" as const }, transcriber: "DeepSeek ASR", mode: "manual" as const };
	vi.mocked(getConfig).mockReturnValueOnce(next);
	await h.asr("deepseek");
	expect(h.ui.custom).not.toHaveBeenCalled();
	expect(h.ui.notify).toHaveBeenCalledWith(expect.stringContaining("DeepSeek ASR"), "info");
	pending.resolve("first");
	await tick();
	await h.capture();
	expect(vi.mocked(transcribe).mock.calls.map(([backend]) => backend)).toEqual([["local-asr"], ["local-asr"]]);
	await h.manage("[audio3]", "Transcribe");
	expect(vi.mocked(transcribe).mock.calls[2][0]).toMatchObject({ provider: "deepseek" });
	expect(h.input("[audio1][audio2]").text.match(/Transcribed by Test ASR/g)).toHaveLength(2);
	expect(h.input("[audio3]").text).toContain("Transcribed by DeepSeek ASR.");
	await h.close();
});

it("shows a cross on click or Enter with missing credentials and clears it on navigation", async () => {
	initTheme("dark", false);
	vi.stubEnv("MINIMAX_API_KEY", undefined);
	vi.stubEnv("MINIMAX_CN_API_KEY", "example");
	const h = host();
	await h.start();
	const done = vi.fn();
	let list!: Required<Pick<Component, "handleMouse" | "handleInput" | "render">>;
	h.ui.custom.mockImplementationOnce(factory => {
		const keys = {
			getKeys: () => [],
			matches: (data: string, id: string) => data === "\x13" ? id === "app.models.save" : id === "tui.select.confirm",
		};
		list = factory({ requestRender() {} }, { fg: (color: string, s: string) => s === "✗" ? color + s : s }, keys, done);
	});
	await h.asr("minimax");
	expect(h.ui.notify).not.toHaveBeenCalled();
	const move = (wheelDelta: number) => list.handleMouse({ type: "wheel", wheelDelta, x: 4, y: 5 } as TuiMouseEvent);
	const click = (type: "press" | "click") => list.handleMouse({ type, button: "left", x: 4, y: 6 } as TuiMouseEvent);
	const row = () => list.render(110)[6];
	move(1);
	expect(row()).toContain("→");
	list.handleInput("\x13");
	expect(row()).toContain("→");
	list.handleInput("\r");
	expect(row()).toContain("error✗");
	expect(done).not.toHaveBeenCalled();
	move(-1);
	click("press");
	expect(row()).toContain("→");
	click("click");
	expect(row()).toContain("error✗");
	expect(row()).not.toContain("→");
	expect(list.render(36)[6]).toContain("error✗");
	expect(done).not.toHaveBeenCalled();
	expect(readdirSync(root)).toEqual([]);
	move(-1);
	move(1);
	expect(row()).toContain("→");
	expect(row()).not.toContain("✗");
	move(-1);
	list.handleInput("\r");
	expect(done).toHaveBeenCalledWith(expect.objectContaining({ item: expect.objectContaining({ value: "minimax-cn/asr-1.0" }) }));
	await h.close();
});

it("keeps the local model on direct requests for an unavailable provider or model", async () => {
	vi.stubEnv("OPENAI_API_KEY", undefined);
	const h = host();
	await h.start();
	await h.asr("openai");
	await h.asr("openai/gpt-transcribe");
	expect(h.ui.notify).not.toHaveBeenCalledWith(expect.any(String), "info");
	expect(h.ui.custom).not.toHaveBeenCalled();
	expect(readdirSync(root)).toEqual([]);
	await h.close();
});

it("rechecks credentials before saving a selection made in an open picker", async () => {
	vi.stubEnv("MINIMAX_CN_API_KEY", "example");
	const h = host();
	await h.start();
	const backend = { id: "minimax-cn", provider: "minimax-cn" as const, model: "asr-1.0" };
	vi.mocked(getConfig).mockReturnValueOnce({ ...getConfig(), backend });
	h.ui.custom.mockImplementationOnce(() => {
		vi.stubEnv("MINIMAX_CN_API_KEY", undefined);
		return { item: { value: "minimax-cn/asr-1.0", selection: { provider: "minimax-cn" } }, save: true };
	});
	await h.asr();
	expect(readdirSync(root)).toEqual([]);
	expect(h.ui.notify).not.toHaveBeenCalled();
	await h.close();
});

it("ignores a cancelled picker and a save returned by a closed session", async () => {
	const h = host();
	await h.start();
	await h.asr();
	const pending = deferred<unknown>();
	h.ui.custom.mockReturnValueOnce(pending.promise);
	const late = h.asr();
	await h.start();
	pending.resolve({ item: { value: "deepseek", selection: { provider: "deepseek" } }, save: true });
	await late;
	expect(readdirSync(root)).toEqual([]);
	expect(h.ui.notify).not.toHaveBeenCalled();
	await h.close();
});

it("renders only the active recording's waveform, time and shortcuts at the available width", async () => {
	const h = host("off");
	await h.start();
	const pending = h.toggle();
	const update = vi.mocked(record).mock.calls[0][1]!;
	update({ levels: [1, 4, 7], seconds: 69 });
	const [top, line, bottom] = h.render()!;
	expect(top.endsWith("⡀⡇")).toBe(true);
	expect(line).toMatch(/REC  01:09 .*⠆⡇⡇ +↻ dots +F5 stop +Esc cancel/);
	expect(bottom.endsWith("⠁⡇")).toBe(true);
	expect(h.render(16)?.[1]).toMatch(/01:09 .*⠆⡇⡇$/);
	await h.toggle();
	await pending;
	expect(h.render()?.[0]).not.toContain("⠆⡇⡇");
	const again = h.toggle();
	expect(h.render()?.at(-2)).toContain("REC  00:00");
	expect(h.render()?.at(-2)).not.toContain("⠆⡇⡇");
	await h.close();
	await again;
});

it.each(WAVE_STYLES)("fits %s into narrow and wide terminals", async (style) => {
	const h = host("off", style);
	await h.start();
	const pending = h.toggle();
	vi.mocked(record).mock.calls[0][1]!({ levels: [0, 1, 2, 3, 4, 5, 6, 7], seconds: 6001 });
	for (const width of [0, 5, 16, 40, 69, 70, 80, 120, 180]) {
		const lines = h.render(width)!;
		expect(lines).toHaveLength(["bars", "mini"].includes(style) ? 1 : 3);
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		if (width >= 80) expect(lines.join("")).toContain("↻ " + style);
	}
	await h.close();
	await pending;
});

it("cycles the same live samples without changing the draft or another session", async () => {
	const h = host("off");
	const other = host("off");
	await h.start();
	await other.start();
	await h.capture();
	const pending = h.toggle();
	const otherPending = other.toggle();
	vi.mocked(record).mock.calls[1][1]!({ levels: [0, 7], seconds: 4 });
	expect(h.render()?.[2]).toContain("↻ dots");
	expect(h.click(3, 2)).toBeUndefined();
	expect(h.click(21, 1)).toEqual({ handled: true });
	expect(h.render()?.[2]).toContain("⠒⣿");
	expect(other.render()?.[1]).toContain("↻ dots");
	for (const style of ["lines", "bold", "bars", "mini", "dots"]) {
		const rows = h.render()!;
		const y = rows.findIndex(line => line.includes("↻"));
		h.click(rows[y].indexOf("↻"), y);
		expect(h.render()?.join("")).toContain("↻ " + style);
	}
	expect(h.render()?.[2]).toContain("00:04");
	expect(h.ui.getEditorText()).toBe("[audio1][audio2]");
	expect(record).toHaveBeenCalledTimes(3);
	expect(play).not.toHaveBeenCalled();
	await h.close();
	await other.close();
	await Promise.all([pending, otherPending]);
});

it("keeps rolling captions outside the draft and uses only final ASR when Enter stops recording", async () => {
	const h = host("auto", "dots", { provider: "minimax-cn" });
	vi.mocked(getConfig).mockReturnValue({ ...getConfig(), preview: ["local-preview"] });
	await h.start();
	const final = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(final.promise);
	h.ui.setEditorText("request ");
	const recording = h.toggle();
	const captions = vi.mocked(record).mock.calls[0][3]!;
	expect(captions.command).toEqual(["local-preview"]);
	captions.update("临时字幕");
	expect(h.render(110)?.[1]).toContain("临时字幕");
	captions.update("修改函数");
	expect(h.render(110)?.[1]).toContain("修改函数");
	expect(h.render(110)?.join("")).not.toContain("临时字幕");
	expect(h.ui.getEditorText()).toBe("request [audio1]");
	expect(transcribe).not.toHaveBeenCalled();
	const sent = h.enter();
	expect(h.ui.getEditorText()).toBe("");
	await recording;
	captions.update("过期字幕");
	const view = h.render()?.join("") ?? "";
	expect(view).toContain("▶ [audio1]");
	expect(view).toContain("Transcribing…");
	expect(view).not.toContain("过期字幕");
	h.ui.setEditorText("next");
	final.resolve("final result");
	const result = await sent;
	expect(result.action).toBe("transform");
	expect(result.text).toContain("request [audio: ");
	expect(result.text).toContain("final result");
	expect(result.text).not.toMatch(/字幕|修改函数/);
	expect(h.ui.getEditorText()).toBe("next");
	expect(h.render()).toEqual([]);
	expect(transcribe).toHaveBeenCalledOnce();
	await h.close();
});

it("cancels just the active marker and ignores captions from a previous recording", async () => {
	const h = host();
	vi.mocked(getConfig).mockReturnValue({ ...getConfig(), preview: ["local-preview"] });
	await h.start();
	h.ui.setEditorText("a ");
	const first = h.toggle();
	const update = vi.mocked(record).mock.calls[0][3]!.update;
	h.ui.pasteToEditor(" b");
	[...h.listeners][0]("\x1b");
	await first;
	expect(h.ui.getEditorText()).toBe("a  b");
	const second = h.toggle();
	update("stale");
	expect(h.render()?.join("")).not.toContain("stale");
	expect(transcribe).not.toHaveBeenCalled();
	await h.close();
	await second;
});

function simulateLiveRecording() {
	const tail = deferred<Awaited<LiveAudio["ready"]>>();
	const dispose = vi.fn(async () => { tail.reject(cancelled()); });
	vi.mocked(record).mockImplementationOnce((path) => {
		writeFileSync(path, "original");
		const capture = deferred<LiveAudio>();
		return {
			stop: () => capture.resolve({ ready: tail.promise, dispose }),
			cancel: () => capture.reject(cancelled()),
			done: capture.promise,
		};
	});
	return { tail, dispose };
}

it("waits for stop and the last denoised sample before ASR, retaining original playback and path", async () => {
	const h = host("auto", "dots", { provider: "azure" });
	await h.start();
	const { tail, dispose } = simulateLiveRecording();
	const pending = h.toggle();
	const [file, , denoiser] = vi.mocked(record).mock.calls[0];
	expect(denoiser).toEqual(["denoise"]);
	expect(transcribe).not.toHaveBeenCalled();
	await h.toggle();
	await pending;
	expect(h.ui.getEditorText()).toBe("[audio1]");
	expect(transcribe).not.toHaveBeenCalled();
	vi.mocked(transcribe).mockImplementationOnce(async (_, __, ___, ____, timing) => {
		timing!.asrMs = 250;
		return "spoken";
	});
	tail.resolve({ path: "enhanced.wav", readyAt: performance.now() });
	await tick();
	expect(transcribe).toHaveBeenCalledWith(expect.objectContaining({ provider: "azure" }),
		"enhanced.wav", expect.any(AbortSignal), undefined, expect.objectContaining({ denoiseMs: expect.any(Number) }));
	expect(dispose).toHaveBeenCalledOnce();
	vi.mocked(play).mockResolvedValueOnce(undefined);
	await h.manage("[audio1]", "Play");
	expect(play).toHaveBeenCalledWith(file, expect.any(AbortSignal));
	expect(h.ui.select).toHaveBeenLastCalledWith(expect.stringMatching(/Ready in .*Denoise tail .*ASR 0.25s/), expect.any(Array));
	const sent = h.input("[audio1]").text;
	expect(sent).toContain("[audio: " + file + "]");
	expect(sent).not.toMatch(/enhanced|Denoise tail/);
	await h.close();
});

it("keeps the original on live failure, blocks upload and denoises again only on retry", async () => {
	const h = host();
	await h.start();
	const { tail, dispose } = simulateLiveRecording();
	await h.capture();
	tail.reject(new Error("Denoising failed"));
	await tick();
	expect(transcribe).not.toHaveBeenCalled();
	expect(h.render()?.[0]).toContain("Transcription failed");
	expect(dispose).toHaveBeenCalledOnce();
	await h.manage("[audio1]", "Retry");
	expect(vi.mocked(transcribe).mock.calls[0][3]).toEqual(["denoise"]);
	await h.close();
});

it("cancels the live tail when the user requests only the original path", async () => {
	const h = host();
	await h.start();
	const { dispose } = simulateLiveRecording();
	await h.capture();
	await h.manage("[audio1]", "Use path only");
	expect(dispose).toHaveBeenCalled();
	expect(transcribe).not.toHaveBeenCalled();
	expect(h.ui.notify).not.toHaveBeenCalled();
	expect(h.input("[audio1]").text).toMatch(/^\[audio: .*wav\]$/);
	await h.close();
});

it("serializes queued clips and retries after a 429 only for that provider and session", async () => {
	vi.stubEnv("DEEPSEEK_API_KEY", "example");
	const initial = { provider: "minimax-cn" as const, maxConcurrentChunks: 3 };
	const h = host("auto", "dots", initial);
	await h.start();
	const first = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(first.promise);
	await h.capture();
	await h.capture();
	expect(transcribe).toHaveBeenCalledOnce();
	first.reject(new RateLimitError("HTTP 429"));
	await tick();
	expect(h.ui.notify).toHaveBeenCalledWith(expect.stringContaining("429"), "warning");
	expect(vi.mocked(transcribe).mock.calls[1][0]).toMatchObject({ maxConcurrentChunks: 1 });
	await h.manage("[audio1]", "Retry");
	expect(vi.mocked(transcribe).mock.calls[2][0]).toMatchObject({ maxConcurrentChunks: 1 });
	vi.mocked(getConfig).mockReturnValueOnce({ ...getConfig(), backend: { provider: "deepseek", maxConcurrentChunks: 3 } });
	await h.asr("deepseek");
	await h.capture();
	expect(vi.mocked(transcribe).mock.calls[3][0]).toMatchObject({ provider: "deepseek", maxConcurrentChunks: 3 });
	await h.start();
	await h.capture();
	expect(vi.mocked(transcribe).mock.calls[4][0]).toMatchObject({ provider: "minimax-cn", maxConcurrentChunks: 3 });
	expect(initial.maxConcurrentChunks).toBe(3);
	await h.close();
});

it("shows the upload destination and waits for manual cloud transcription", async () => {
	const h = host("manual", "dots", { provider: "azure" });
	await h.start();
	await h.capture();
	expect(vi.mocked(record).mock.calls[0][2]).toBeUndefined();
	expect(transcribe).not.toHaveBeenCalled();
	expect(h.render()?.join("")).toContain("f6 → Transcribe · Upload to Test ASR");
	await h.manage("[audio1]", "Transcribe");
	expect(h.ui.select).toHaveBeenLastCalledWith("[audio1] · Upload to Test ASR to transcribe", expect.any(Array));
	expect(transcribe).toHaveBeenCalledWith(expect.objectContaining({ provider: "azure" }),
		expect.any(String), expect.any(AbortSignal), ["denoise"], expect.any(Object));
	expect(h.input("[audio1]").text).toContain("Transcribed by Test ASR.");
	expect(h.render()?.join("")).not.toContain("Upload to");
	await h.close();
});

it("does not resolve a ChatGPT login or send a newly switched OAuth token to speech APIs", async () => {
	const h = host("manual", "dots", { provider: "openai", model: "gpt-transcribe" });
	const registry = {
		getAll: () => [{ provider: "openai", baseUrl: "https://api.openai.com/v1" }],
		getProviderAuthStatus: () => ({ configured: true, source: "stored" }),
		isUsingOAuth: vi.fn().mockReturnValue(true),
		getApiKeyForProvider: vi.fn().mockResolvedValue("login-token"),
		getProviderAuth: vi.fn().mockResolvedValue({ auth: { apiKey: "login-token" }, source: "OAuth" }),
	};
	await h.start("tui", registry);
	await h.capture();
	await h.manage("[audio1]", "Transcribe");
	const [service] = vi.mocked(transcribe).mock.calls[0];
	if (!("provider" in service)) throw new Error("Expected online service");
	await expect(service.lookup!("openai")).resolves.toBeUndefined();
	expect(registry.getProviderAuth).not.toHaveBeenCalled();
	registry.isUsingOAuth.mockReturnValue(false);
	await expect(service.lookup!("openai")).resolves.toBeUndefined();
	expect(registry.getProviderAuth).toHaveBeenCalledOnce();
	expect(registry.getApiKeyForProvider).not.toHaveBeenCalled();
	await h.close();
});

it("scopes Pi credentials to one session, provider and custom endpoint origin", async () => {
	const baseUrl = "https://example.invalid/v1";
	const service = { provider: "openai" as const, id: "example", baseUrl, model: "speech" };
	const a = host("manual", "dots", service);
	const b = host("manual", "dots", service);
	const registry = (key: string) => ({
		getAll: () => [{ provider: "example", baseUrl: "https://example.invalid/chat" }],
		getProviderAuthStatus: () => ({ configured: true }),
		isUsingOAuth: () => false,
		getProviderAuth: vi.fn().mockResolvedValue({ auth: { apiKey: key }, source: "stored credential" }),
	});
	const first = registry("first");
	const second = registry("second");
	await a.start("tui", first);
	await b.start("tui", second);
	await a.capture();
	await b.capture();
	await a.manage("[audio1]", "Transcribe");
	await b.manage("[audio1]", "Transcribe");
	const [[left], [right]] = vi.mocked(transcribe).mock.calls;
	if (!("provider" in left && "provider" in right)) throw new Error("Expected online services");
	await expect(left.lookup!("example", "https://other.invalid")).resolves.toBeUndefined();
	await expect(left.lookup!("another", baseUrl)).resolves.toBeUndefined();
	expect(first.getProviderAuth).not.toHaveBeenCalled();
	await expect(left.lookup!("example", baseUrl)).resolves.toBe("first");
	await a.close();
	await expect(right.lookup!("example", baseUrl)).resolves.toBe("second");
	expect(b.input("[audio1]").text).not.toContain("second");
	await b.close();
});

it("marks each transcript and keeps surrounding text outside its code block", async () => {
	const h = host();
	await h.start();
	await h.capture();
	await h.capture();
	const [[a], [b]] = vi.mocked(record).mock.calls;
	const block = [
		"<!-- Begin transcript. Transcribed by Test ASR. -->",
		"```text", "请修改这个函数", "```",
		"<!-- End transcript -->",
	].join("\n");
	expect(h.input("before [audio1][audio2]after").text).toBe(
		`before [audio: ${a}]\n${block}\n[audio: ${b}]\n${block}\nafter`,
	);
	expect(h.input("[audio1]\nafter").text).toBe(`[audio: ${a}]\n${block}\nafter`);
	expect(h.ui.getEditorText()).toBe("[audio1][audio2]");
	await h.close();
});

it("keeps embedded Markdown fences inside a user-supplied transcript", async () => {
	const h = host("manual");
	await h.start();
	await h.capture();
	const text = "示例\n```ts\nconst n = 1\n```\n````";
	h.ui.editor.mockResolvedValue(text);
	await h.manage("[audio1]", "Edit transcript");
	const sent = h.input("[audio1]").text;
	expect(sent).toContain("Provided by the user.");
	expect(sent).not.toContain("Test ASR");
	expect(sent).toContain(["`````text", text, "`````", "<!-- End transcript -->"].join("\n"));
	await h.manage("[audio1]", "Transcribe");
	expect(h.input("[audio1]").text).toContain("Transcribed by Test ASR.");
	h.ui.editor.mockResolvedValue("");
	await h.manage("[audio1]", "Edit transcript");
	expect(await h.enter()).toEqual({ action: "handled" });
	expect(h.ui.getEditorText()).toBe("[audio1]");
	await h.manage("[audio1]", "Use path only");
	expect(h.input("[audio1]").text).toBe(`[audio: ${vi.mocked(record).mock.calls[0][0]}]`);
	await h.close();
});

it("adds a playable reference, edits its transcript, and retains the submitted file", async () => {
	const h = host();
	await h.start();
	expect(readdirSync(root)).toEqual([]);
	h.ui.setEditorText("Keep [fig1] [audio1] ");
	await h.capture();
	const file = vi.mocked(record).mock.calls[0][0];
	expectPrivate(dirname(file));
	expect(h.ui.getEditorText()).toBe("Keep [fig1] [audio1] [audio2]");
	expect(convertAudio).not.toHaveBeenCalled();
	expect(transcribe).toHaveBeenCalledWith(["local-asr"], file, expect.any(AbortSignal), ["denoise"], expect.any(Object));
	expect(h.render()?.[0]).toContain("▶ [audio2] 1.3s  请修改这个函数");
	expect(h.click(1)).toBeUndefined();
	expect(h.click(3)).toEqual({ handled: true });
	expect(h.render()?.[0]).toContain("■");
	expect(play).toHaveBeenCalledWith(file, expect.any(AbortSignal));
	h.click(4);
	expect(vi.mocked(play).mock.calls[0][1].aborted).toBe(true);
	h.ui.editor.mockResolvedValue("改这里");
	await h.manage("[audio2]", "Edit transcript");
	const text = h.ui.getEditorText();
	expect(h.input(text, "rpc")).toBeUndefined();
	const queued = h.input(text, "extension");
	expect(queued).toMatchObject({ action: "transform" });
	expect(queued.text).toContain(`Keep [fig1] [audio1] [audio: ${file}]\n<!-- Begin transcript.`);
	const sent = h.input(text);
	expect(sent.action).toBe("transform");
	expect(sent.text).toContain(`Keep [fig1] [audio1] [audio: ${file}]\n<!-- Begin transcript.`);
	expect(sent.text).toContain("Transcribed by Test ASR and edited by the user.");
	expect(sent.text).toContain("```text\n改这里\n```\n<!-- End transcript -->");
	await h.close();
	expect(existsSync(file)).toBe(true);
	expect(h.ui.notify).not.toHaveBeenCalled();
});

it("sends once after the referenced ASR finishes, leaving the next draft alone", async () => {
	const h = host("auto", "dots", { provider: "minimax-cn" });
	await h.start();
	const first = deferred<string>();
	const later = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(first.promise).mockReturnValueOnce(later.promise);
	h.ui.setEditorText("before ");
	await h.capture();
	await h.capture();
	h.ui.setEditorText("before [audio1] after");
	const sent = vi.fn();
	const submission = Promise.resolve(h.enter()).then(sent);
	await tick();
	expect(sent).not.toHaveBeenCalled();
	expect(h.ui.getEditorText()).toBe("");
	expect(h.render()?.join("")).toContain("Transcribing…");
	h.ui.setEditorText("next draft");
	first.resolve("first transcript");
	await submission;
	expect(sent).toHaveBeenCalledOnce();
	const result = sent.mock.calls[0][0];
	expect(result.action).toBe("transform");
	expect(result.text).toMatch(/^before \[audio: /);
	expect(result.text).toContain("\n```text\nfirst transcript\n```\n<!-- End transcript -->\n after");
	expect(h.ui.getEditorText()).toBe("next draft");
	expect(h.render()).toEqual([]);
	later.resolve("unrelated");
	await h.close();
});

it("waits for a clip when another extension resends queued input", async () => {
	const h = host();
	await h.start();
	const pending = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(pending.promise);
	await h.capture();
	expect(await h.input("plain queued text", "extension")).toBeUndefined();
	const submission = Promise.resolve(h.input("queued [audio1]", "extension"));
	await tick();
	expect(h.render()?.join("")).toContain("Transcribing…");
	pending.resolve("queued transcript");
	const result = await submission;
	expect(result).toMatchObject({ action: "transform" });
	expect(result.text).toContain("[audio: ");
	expect(result.text).toContain("queued transcript");
	await h.close();
});

it("lets a waiting clip use path only or be removed from the pending message", async () => {
	const h = host();
	await h.start();
	const pending = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(pending.promise);
	await h.capture();
	const submission = h.enter();
	await tick();
	expect(h.render()?.join("")).toContain("Transcribing…");
	await h.manage("[audio1]", "Use path only");
	pending.resolve("late transcript");
	const result = await submission;
	expect(result).toMatchObject({ action: "transform" });
	expect(result.text).toBe(`[audio: ${vi.mocked(record).mock.calls[0][0]}]`);
	await h.close();
});

it("strips a removed waiting clip label from the restored message", async () => {
	const h = host();
	await h.start();
	const pending = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(pending.promise);
	await h.capture();
	h.ui.setEditorText("before [audio1] after");
	const submission = h.enter();
	await tick();
	await h.manage("[audio1]", "Remove");
	pending.resolve("late transcript");
	expect(await submission).toEqual({ action: "handled" });
	expect(h.ui.getEditorText()).toBe("before  after");
	expect(h.ui.notify).toHaveBeenCalledWith(expect.stringContaining("Audio removed."), "warning");
	await h.close();
});

it("waits for all clips including live denoising and expands duplicate references in draft order", async () => {
	const h = host();
	await h.start();
	const { tail } = simulateLiveRecording();
	const second = deferred<string>();
	vi.mocked(transcribe).mockResolvedValueOnce("one").mockReturnValueOnce(second.promise);
	await h.capture();
	await h.capture();
	h.ui.setEditorText("[audio2] [audio1] [audio2]");
	const sent = vi.fn();
	const submission = Promise.resolve(h.enter()).then(sent);
	tail.resolve({ path: "enhanced.wav", readyAt: performance.now() });
	await tick();
	expect(sent).not.toHaveBeenCalled();
	expect(transcribe).toHaveBeenCalledTimes(2);
	expect(h.ui.getEditorText()).toBe("");
	second.resolve("two");
	await submission;
	expect(sent.mock.calls[0][0].text.match(/\b(one|two)\b/g)).toEqual(["two", "one", "two"]);
	expect(h.render()).toEqual([]);
	await h.close();
});

it("never uploads or sends a manual clip implicitly", async () => {
	const h = host("manual", "dots", { provider: "azure" });
	await h.start();
	await h.capture();
	expect(await h.enter()).toEqual({ action: "handled" });
	expect(h.ui.getEditorText()).toBe("[audio1]");
	expect(transcribe).not.toHaveBeenCalled();
	await h.manage("[audio1]", "Transcribe");
	expect((await h.enter()).text).toContain("请修改这个函数");
	await h.close();
});

it("keeps an empty ASR result out of the prompt and restores the unsent draft", async () => {
	const h = host();
	await h.start();
	const pending = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(pending.promise);
	await h.capture();
	const submission = h.enter();
	pending.resolve(" \t\n");
	expect(await submission).toEqual({ action: "handled" });
	expect(h.ui.getEditorText()).toBe("[audio1]");
	expect(h.render()?.join("")).toContain("Transcription failed");
	await h.close();
});

it("drops a pending send on session switch without touching the next editor", async () => {
	const h = host();
	await h.start();
	const pending = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(pending.promise);
	await h.capture();
	const submission = h.enter();
	const switched = h.start();
	h.ui.setEditorText("new session");
	pending.resolve("late result");
	await switched;
	expect(await submission).toEqual({ action: "handled" });
	expect(h.ui.getEditorText()).toBe("new session");
	expect(h.render()).toEqual([]);
	expect(h.ui.notify).not.toHaveBeenCalled();
	await h.close();
});

it("keeps new typing intact after failure and permits retry from editor history", async () => {
	const h = host();
	await h.start();
	const pending = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(pending.promise);
	await h.capture();
	h.ui.setEditorText("before [audio1]");
	const submission = h.enter();
	expect(h.ui.getEditorText()).toBe("");
	h.ui.setEditorText("typed since submit");
	expect(transcribe).toHaveBeenCalledTimes(1);
	pending.reject(new Error("missing backend"));
	expect(await submission).toEqual({ action: "handled" });
	expect(h.ui.getEditorText()).toBe("typed since submit");
	expect(h.render()).toEqual([]);
	// A failed backend must not start a fallback or upload the clip automatically.
	expect(transcribe).toHaveBeenCalledTimes(1);
	h.ui.setEditorText("before [audio1]");
	expect(await h.enter()).toEqual({ action: "handled" });
	expect(h.ui.getEditorText()).toBe("before [audio1]");
	await h.manage("[audio1]", "Retry");
	expect(transcribe).toHaveBeenCalledTimes(2);
	expect(vi.mocked(transcribe).mock.calls.map(([command]) => command)).toEqual([["local-asr"], ["local-asr"]]);
	expect((await h.enter()).text).toContain("请修改这个函数\n```\n<!-- End transcript -->");
	await h.close();
});

it("passes a compatible local WAV straight to the backend without copying it", async () => {
	const h = host();
	await h.start();
	const file = join(root, "source.wav");
	writeFileSync(file, "audio");
	await h.attach(file);
	await tick();
	expect(convertAudio).not.toHaveBeenCalled();
	expect(transcribe).toHaveBeenCalledWith(["local-asr"], file, expect.any(AbortSignal), undefined, expect.any(Object));
	await h.close();
	expect(readdirSync(root)).toEqual(["source.wav"]);
});

it("converts an imported file only on request and never deletes the original", async () => {
	const h = host("manual");
	await h.start();
	const file = join(root, "audio file.ogg");
	writeFileSync(file, "source");
	h.ui.input.mockResolvedValue('"audio file.ogg"');
	await h.manage();
	expect(h.ui.getEditorText()).toBe("[audio1]");
	expect(convertAudio).not.toHaveBeenCalled();
	await h.manage("[audio1]", "Transcribe");
	const [, converted] = vi.mocked(convertAudio).mock.calls[0];
	expect(transcribe).toHaveBeenCalledWith(["local-asr"], converted, expect.any(AbortSignal), undefined, expect.any(Object));
	expect(existsSync(converted)).toBe(false);
	await h.manage("[audio1]", "Remove");
	expect(h.ui.getEditorText()).toBe("");
	await h.close();
	expect(readdirSync(root)).toEqual(["audio file.ogg"]);
});

it("serializes work and can explicitly send the original path after cancelling", async () => {
	const h = host();
	await h.start();
	const file = join(root, "clip.mp3");
	writeFileSync(file, "audio");
	vi.mocked(transcribe).mockImplementationOnce((_, __, signal) => new Promise((_, reject) => {
		signal.addEventListener("abort", () => reject(cancelled()));
	}));
	await h.capture();
	await h.attach(file);
	await tick();
	expect(convertAudio).not.toHaveBeenCalled();
	await h.manage("[audio1]", "Use path only");
	const recording = vi.mocked(record).mock.calls[0][0];
	const sent = h.input(h.ui.getEditorText()).text;
	expect(sent).toContain(`[audio: ${recording}][audio: ${file}]\n<!-- Begin transcript.`);
	expect(sent).toContain("```text\n请修改这个函数\n```");
	expect(h.ui.notify).not.toHaveBeenCalled();
	await h.close();
});

it("attaches from the menu without overwriting a draft or rendering terminal controls", async () => {
	const h = host();
	await h.start();
	h.ui.setEditorText("Please compare ");
	await h.capture();
	const file = join(root, "other clip.ogg");
	writeFileSync(file, "audio");
	h.ui.input.mockResolvedValue(file);
	vi.mocked(transcribe).mockResolvedValueOnce("first\r\nsecond\x1b[2J");
	await h.manage("Attach audio file…");
	expect(h.ui.getEditorText()).toBe("Please compare [audio1][audio2]");
	expect(h.render()).toHaveLength(2);
	expect(h.render()?.[1]).toContain("first second");
	expect(h.render()?.[1]).not.toMatch(/[\x1b\r\n]/);
	expect(h.input(h.ui.getEditorText()).text).toContain("first\nsecond");
	expect(h.input("[audio2]").text).toContain("first\nsecond");
	await h.close();
});

it("cancels in-flight conversion on session switch and only cleans owned files", async () => {
	const h = host();
	await h.start();
	const file = join(root, "source.mp3");
	writeFileSync(file, "original");
	vi.mocked(convertAudio).mockImplementationOnce((_, output, signal) => new Promise((_, reject) => {
		writeFileSync(output, "partial");
		signal.addEventListener("abort", () => reject(cancelled()));
	}));
	await h.attach(file);
	await tick();
	const [, converted, signal] = vi.mocked(convertAudio).mock.calls[0];
	const other = join(dirname(converted), "unrelated.wav");
	writeFileSync(other, "keep");
	await h.start();
	expect(signal.aborted).toBe(true);
	expect(h.ui.notify).not.toHaveBeenCalled();
	expect(transcribe).not.toHaveBeenCalled();
	expect(existsSync(file)).toBe(true);
	expect(existsSync(other)).toBe(true);
	expect(existsSync(converted)).toBe(false);
	await h.close();
});

it("does not cancel a recording for Esc while a UI prompt is open", async () => {
	const h = host("off");
	await h.start();
	h.ui.setEditorText("draft");
	const recording = h.toggle();
	expect(h.render()?.[1]).toContain("REC");
	const input = [...h.listeners][0];
	h.promptStart();
	expect(input("\x1b")).toBeUndefined();
	expect(h.render()?.[1]).toContain("REC");
	h.promptEnd();
	expect(input("\x1b")).toEqual({ consume: true });
	await recording;
	expect(h.ui.getEditorText()).toBe("draft");
	await h.close();
});

it("stops a recording on Enter in the terminal listener", async () => {
	const h = host();
	await h.start();
	const recording = h.toggle();
	const input = [...h.listeners][0];
	h.promptStart();
	input("\r");
	expect(vi.mocked(record).mock.results[0].value.stop).not.toHaveBeenCalled();
	h.promptEnd();
	expect(input("\r")).toBeUndefined();
	expect(vi.mocked(record).mock.results[0].value.stop).toHaveBeenCalledOnce();
	await recording;
	expect(h.render()?.join("")).not.toContain("REC");
	await h.close();
});

it("waits for playback to release an unsent recording before session cleanup", async () => {
	const h = host("off");
	await h.start();
	await h.capture();
	const file = vi.mocked(record).mock.calls[0][0];
	const player = deferred<void>();
	vi.mocked(play).mockReturnValueOnce(player.promise);
	const playing = h.manage("[audio1]", "Play");
	await tick();
	const closing = h.close();
	try {
		await tick();
		expect(vi.mocked(play).mock.calls[0][1].aborted).toBe(true);
		expect(existsSync(file)).toBe(true);
	} finally {
		player.resolve();
		await Promise.all([playing, closing]);
	}
	expect(existsSync(file)).toBe(false);
});

it("isolates recordings, cancels with Esc, and cleans up on restart or shutdown", async () => {
	const a = host("off");
	const b = host("off");
	await a.start();
	await b.start();
	a.ui.setEditorText("existing");
	const first = a.toggle();
	expect(a.render()?.[1]).toContain("REC");
	const input = [...a.listeners][0];
	expect(input("x")).toBeUndefined();
	expect(input("\x1b")).toEqual({ consume: true });
	await first;
	expect(a.ui.getEditorText()).toBe("existing");
	expect(a.ui.notify).not.toHaveBeenCalled();
	expect(input("\x1b")).toBeUndefined();
	await a.capture();
	await b.capture();
	const [, [pathA], [pathB]] = vi.mocked(record).mock.calls;
	expect(dirname(pathA)).not.toEqual(dirname(pathB));
	await a.start();
	expect(a.listeners.size).toBe(1);
	expect(existsSync(pathA)).toBe(false);
	expect(existsSync(pathB)).toBe(true);
	expect(b.input("[audio1]").text).toBe(`[audio: ${pathB}]`);
	const active = a.toggle();
	await b.close();
	await a.close();
	await active;
	expect(a.listeners.size).toBe(0);
	expect(readdirSync(root)).toHaveLength(1);
	expect(existsSync(pathB)).toBe(true);
	expect(transcribe).not.toHaveBeenCalled();
});

it("does nothing outside the TUI and rejects missing files", async () => {
	const h = host();
	await h.start("rpc");
	await h.toggle();
	expect(record).not.toHaveBeenCalled();
	expect(h.listeners.size).toBe(0);
	await h.start();
	await h.attach("absent.ogg");
	expect(h.ui.notify).toHaveBeenCalledWith(expect.any(String), "error");
	expect(h.ui.getEditorText()).toBe("");
	await h.close();
});
