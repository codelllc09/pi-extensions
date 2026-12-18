import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Component, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import audioInput from "../index.ts";
import { type Config, getConfig } from "../config.ts";
import { convertAudio, play, record, transcribe } from "../runtime.ts";

vi.mock("../config.ts", () => ({ getConfig: vi.fn() }));
vi.mock("../runtime.ts", () => ({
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
	vi.mocked(record).mockImplementation((file) => {
		writeFileSync(file, "recording");
		const { promise, resolve, reject } = deferred<void>();
		return { stop: resolve, cancel: () => reject(cancelled()), done: promise };
	});
	vi.mocked(convertAudio).mockImplementation(async (_, output) => writeFileSync(output, "converted"));
	vi.mocked(transcribe).mockResolvedValue("请修改这个函数");
	vi.mocked(play).mockImplementation(async (_, signal) => new Promise((_, reject) => {
		signal.addEventListener("abort", () => reject(cancelled()));
	}));
});

afterEach(() => {
	vi.resetAllMocks();
	rmSync(root, { recursive: true, force: true });
});

function host(mode: Config["mode"] = "auto") {
	vi.mocked(getConfig).mockReturnValue({
		mode, directory: root, command: ["local-asr"], shortcut: "f5", manageShortcut: "f6",
	});
	const hooks: Record<string, (...args: any[]) => any> = {};
	const keys: Record<string, () => Promise<void>> = {};
	let attach: (args: string) => Promise<void>;
	let widget: Component | undefined;
	let draft = "";
	const listeners = new Set<(data: string) => unknown>();
	const ui = {
		getEditorText: () => draft,
		setEditorText: (value: string) => { draft = value; },
		pasteToEditor: (value: string) => { draft += value; },
		input: vi.fn(), select: vi.fn(), editor: vi.fn(), notify: vi.fn(),
		onTerminalInput(handler: (data: string) => unknown) {
			listeners.add(handler);
			return () => listeners.delete(handler);
		},
		setWidget(_: string, factory: Function | undefined, options: unknown) {
			if (factory) expect(options).toEqual({ placement: "aboveEditor" });
			widget = factory?.({ requestRender() {} }, { fg: (_: string, text: string) => text });
		},
	};
	audioInput({
		on: (name: string, handler: () => void) => { hooks[name] = handler; },
		registerShortcut: (key: string, options: { handler: () => Promise<void> }) => { keys[key] = options.handler; },
		registerCommand: (name: string, options: { handler: typeof attach }) => {
			expect(name).toBe("audio");
			attach = options.handler;
		},
	} as unknown as ExtensionAPI);
	return {
		ui, listeners,
		start: (mode = "tui") => hooks.session_start({}, { mode, ui, cwd: root }),
		close: () => hooks.session_shutdown(),
		attach: (path: string) => attach(path),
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
		click: (x: number) => widget?.handleMouse?.({ type: "click", button: "left", x, y: 0 } as TuiMouseEvent),
		input: (text: string, source = "interactive") => hooks.input({ text, source }),
	};
}

it("renders only the active recording's waveform, time and shortcuts at the available width", async () => {
	const h = host("off");
	await h.start();
	const pending = h.toggle();
	const update = vi.mocked(record).mock.calls[0][1]!;
	update({ bars: "▂▄█", seconds: 69 });
	const [line] = h.render()!;
	expect(line).toMatch(/Recording 1:09 .*▂▄█  f5 stop .*Esc cancel/);
	expect(visibleWidth(line)).toBeLessThanOrEqual(80);
	expect(h.render(16)?.[0]).toMatch(/1:09 .*▂▄█$/);
	expect(visibleWidth(h.render(5)![0])).toBeLessThanOrEqual(5);
	await h.toggle();
	await pending;
	expect(h.render()?.[0]).not.toContain("▂▄█");
	const again = h.toggle();
	expect(h.render()?.at(-1)).toContain("Recording 0:00");
	expect(h.render()?.at(-1)).not.toContain("▂▄█");
	await h.close();
	await again;
});

it("adds a playable reference, edits its transcript, and retains the submitted file", async () => {
	const h = host();
	await h.start();
	expect(readdirSync(root)).toEqual([]);
	h.ui.setEditorText("Keep [fig1] [audio1] ");
	await h.capture();
	const file = vi.mocked(record).mock.calls[0][0];
	expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
	expect(h.ui.getEditorText()).toBe("Keep [fig1] [audio1] [audio2]");
	expect(convertAudio).not.toHaveBeenCalled();
	expect(transcribe).toHaveBeenCalledWith(["local-asr"], file, expect.any(AbortSignal));
	expect(h.render()?.[0]).toContain("▶ [audio2] 1.3s  请修改这个函数");
	expect(h.click(1)).toBeUndefined();
	expect(h.click(3)).toEqual({ handled: true });
	expect(h.render()?.[0]).toContain("■");
	h.click(4);
	expect(vi.mocked(play).mock.calls[0][1].aborted).toBe(true);
	h.ui.editor.mockResolvedValue("改这里");
	await h.manage("[audio2]", "Edit transcript");
	const text = h.ui.getEditorText();
	expect(h.input(text, "extension")).toBeUndefined();
	expect(h.input(text, "rpc")).toBeUndefined();
	expect(h.input(text)).toEqual({ action: "transform", text: `Keep [fig1] [audio1] [audio: ${file}]\n改这里` });
	await h.close();
	expect(existsSync(file)).toBe(true);
	expect(h.ui.notify).not.toHaveBeenCalled();
});

it("restores pending or failed submissions, does not enqueue twice and supports retry", async () => {
	const h = host();
	await h.start();
	const pending = deferred<string>();
	vi.mocked(transcribe).mockReturnValueOnce(pending.promise);
	await h.capture();
	h.ui.setEditorText("");
	expect(h.input("before [audio1]")).toEqual({ action: "handled" });
	expect(h.ui.getEditorText()).toBe("before [audio1]");
	expect(transcribe).toHaveBeenCalledTimes(1);
	pending.reject(new Error("missing backend"));
	await tick();
	h.ui.setEditorText("typed since submit");
	expect(h.input("before [audio1]")).toEqual({ action: "handled" });
	expect(h.ui.getEditorText()).toBe("before [audio1]\ntyped since submit");
	await h.manage("[audio1]", "Retry");
	expect(transcribe).toHaveBeenCalledTimes(2);
	expect(h.input(h.ui.getEditorText()).text).toContain("请修改这个函数\ntyped since submit");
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
	expect(transcribe).toHaveBeenCalledWith(["local-asr"], file, expect.any(AbortSignal));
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
	expect(transcribe).toHaveBeenCalledWith(["local-asr"], converted, expect.any(AbortSignal));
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
	expect(h.input(h.ui.getEditorText()).text).toBe(`[audio: ${recording}][audio: ${file}]\n请修改这个函数`);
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

it("isolates recordings, cancels with Esc, and cleans up on restart or shutdown", async () => {
	const a = host("off");
	const b = host("off");
	await a.start();
	await b.start();
	a.ui.setEditorText("existing");
	const first = a.toggle();
	expect(a.render()?.[0]).toContain("Recording");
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
