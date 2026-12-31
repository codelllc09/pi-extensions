// Exercise Pi's real Markdown tokenizer, caches, ANSI wrapping and cell coordinates.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	getCapabilities, Markdown, setCapabilities, stripTerminalSequences, visibleWidth,
	type Component, type MarkdownTheme, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { afterEach, expect, it, vi } from "vitest";
import { copyToClipboard, type ExtensionAPI, type MarkdownTransformer } from "@earendil-works/pi-coding-agent";
import mdRenderer from "../md-renderer.ts";
import { closedFence, install, type Owner } from "../renderer.ts";
import { copyLabel } from "../presets/minimal.ts";

vi.mock("@earendil-works/pi-coding-agent", () => ({ copyToClipboard: vi.fn() }));

const pass = (s: string) => s;
const theme: MarkdownTheme = {
	heading: pass, link: pass, linkUrl: pass, code: pass, codeBlock: pass, codeBlockBorder: pass,
	quote: pass, quoteBorder: pass, hr: pass, listBullet: pass, italic: pass, underline: pass,
	bold: s => "\x1b[1m" + s + "\x1b[22m", strikethrough: pass, codeBlockIndent: "   ",
};
const cleanups: (() => void)[] = [];
afterEach(() => {
	while (cleanups.length) cleanups.pop()!();
});

function session(settings: Partial<Owner> = {}, renderer = install) {
	const copied: string[] = [];
	const owner: Owner = {
		root: ".", light: () => false, fullscreen: () => true, images: () => 0,
		copy: text => copied.push(text), preview: vi.fn(), ...settings,
	};
	const hook = renderer(owner)!;
	cleanups.push(hook.dispose);
	const mode = { streaming: false };
	function message(source: string, colors = theme) {
		return new Markdown(source, 1, 0, colors, undefined, {
			transform(text) {
				hook.activate(text, mode.streaming);
				return text;
			},
		});
	}
	return { ...hook, copied, mode, message };
}

function draw(md: Markdown, width = 62) {
	const lines = md.render(width);
	expect(lines.join("")).not.toContain("pi-md-");
	for (const row of lines) expect(visibleWidth(row)).toBeLessThanOrEqual(width);
	const plain = lines.map(row => stripTerminalSequences(row).trimEnd());
	const buttons = plain.flatMap((row, y) => {
		const start = row.indexOf(copyLabel);
		if (start < 0) return [];
		const x = visibleWidth(row.slice(0, start)) + 2;
		const mouse = (type: TuiMouseEvent["type"], change?: Partial<TuiMouseEvent>) =>
			(md as Component).handleMouse?.({
				type, button: "left", x, y, screenX: x, screenY: y, width, height: lines.length,
				ctrl: false, shift: false, alt: false, ...change,
			});
		return [{ mouse, click() { mouse("press"); mouse("click"); } }];
	});
	return { lines, plain, buttons };
}
const block = (body: string, lang = "js") => ["```" + lang, body, "```"].join("\n");

it("preserves the assistant source and leaves other Markdown instances untouched", () => {
	const s = session();
	const source = "### Third\n\n" + block("call()");
	const raw = new Markdown(source, 1, 0, theme);
	const before = raw.render(60);
	const body = s.message(source);
	expect(draw(body).plain[0].trim()).toBe("Third");
	expect(draw(body).buttons).toHaveLength(1);
	raw.invalidate();
	expect(raw.render(60)).toEqual(before);
	expect(Object.hasOwn(body, "renderToken")).toBe(false);
	s.dispose();
	expect(body.render(60)).toEqual(before);
});

it("uses six heading colors, underlined links, and a short reading column", () => {
	for (const light of [false, true]) {
		const s = session({ light: () => light });
		const headings = Array.from({ length: 6 }, (_, i) => "#".repeat(i + 1) + " Heading");
		const md = s.message([...headings, "正文内容".repeat(32), "> 一行引用", "[Link](https://example.org)"].join("\n\n"),
			{ ...theme, underline: text => "\x1b[4m" + text + "\x1b[24m" });
		const { lines, plain } = draw(md, 132);
		const titles = lines.filter(row => row.includes("Heading"));
		expect(new Set(titles).size).toBe(6);
		expect(plain.some(row => row.includes("#"))).toBe(false);
		expect(plain.some(row => row.includes("│ 一行引用"))).toBe(true);
		expect(lines.some(row => row.includes("\x1b[4mLink"))).toBe(true);
		for (const row of plain) expect(visibleWidth(row.trim())).toBeLessThanOrEqual(80);
	}
});

it("copies individual source blocks with tabs, blank lines, long CJK rows and repeated text", () => {
	const s = session();
	const parts = ["\talpha()\n\n\treturn 1", "   alpha()\n\n   return 1", "测试🌙".repeat(30), "   alpha()\n\n   return 1"];
	const md = s.message(parts.map(text => block(text)).join("\n\n"));
	for (const width of [28, 112, 32]) {
		const { buttons } = draw(md, width);
		expect(buttons).toHaveLength(parts.length);
		for (const b of buttons) b.click();
		expect(s.copied.splice(0)).toEqual(parts);
	}
});

it("does not copy a spoofed label, modified click, drag, double click or a press before resize", () => {
	const s = session();
	const md = s.message(copyLabel + "\n\n" + block("abc"));
	const [fake, real] = draw(md).buttons;
	fake.click();
	real.mouse("press", { shift: true });
	real.mouse("click", { shift: true });
	real.mouse("press");
	real.mouse("drag");
	real.mouse("click");
	real.mouse("press");
	real.mouse("click", { clickCount: 2 });
	real.mouse("press");
	draw(md, 44).buttons[1].mouse("click");
	expect(s.copied).toEqual([]);
});

it("keeps live blocks quiet and adds a button at stream end even with cached blocks", () => {
	const s = session();
	s.mode.streaming = true;
	const source = block("working()") + "\n\nMore";
	const md = s.message(source);
	expect(draw(md).buttons).toHaveLength(0);
	s.mode.streaming = false;
	md.setText(source);
	draw(md).buttons[0].click();
	expect(s.copied).toEqual(["working()"]);
	const regular = session({ fullscreen: () => false });
	expect(draw(regular.message(source)).buttons).toHaveLength(0);
});

it("recognizes complete top-level fences without turning quoted and unfinished code into buttons", () => {
	expect(closedFence("~~~~lang\nx\n~~~")).toBe(false);
	expect(closedFence("```\nx\n~~~")).toBe(false);
	expect(closedFence("  ~~~lang\nx\n ~~~~~  \n")).toBe(true);
	const s = session();
	const source = ["> ```js\n> x\n> ```", "~~~~text\n```\n~~~~", "```bash\npartial"].join("\n\n");
	const { buttons } = draw(s.message(source));
	expect(buttons).toHaveLength(1);
	buttons[0].click();
	expect(s.copied).toEqual(["```"]);
});

it("isolates interleaved sessions and restores the previous mouse handler", () => {
	const proto = Markdown.prototype as Component;
	const before = proto.handleMouse;
	const previous = vi.fn(() => ({ handled: true }));
	proto.handleMouse = previous;
	cleanups.push(() => { if (before) proto.handleMouse = before; else delete proto.handleMouse; });
	const a = session(), b = session();
	const first = draw(a.message(block("one"))).buttons[0];
	const second = draw(b.message(block("two"))).buttons[0];
	first.click();
	a.dispose();
	first.click();
	second.click();
	expect(a.copied).toEqual(["one"]);
	expect(b.copied).toEqual(["two"]);
	expect(previous).toHaveBeenCalled();
	b.dispose();
	expect(proto.handleMouse).toBe(previous);
});

// A later extension can keep the first hook alive across /reload.
it("binds new code after a module reload under another renderer", async () => {
	const prototype = Markdown.prototype as Component;
	const first = session();
	const above = prototype.render;
	prototype.render = function (width) { return above.call(this, width); };
	first.dispose();
	try {
		vi.resetModules();
		const fresh = await import("../renderer.ts");
		const second = session({}, fresh.install);
		const { buttons } = draw(second.message(block("after reload")));
		buttons[0].click();
		expect(second.copied).toEqual(["after reload"]);
		expect(first.copied).toEqual([]);
	} finally {
		prototype.render = above;
	}
});

it("restores the original method and theme if a host highlighter throws", () => {
	const s = session();
	const broken = { ...theme, highlightCode: () => { throw new Error("broken"); } };
	const md = s.message(block("x"), broken);
	expect(() => md.render(80)).toThrow("broken");
	expect(Object.hasOwn(md, "renderToken")).toBe(false);
	expect(Reflect.get(md, "theme")).toBe(broken);
	expect(draw(s.message(block("ok"))).buttons).toHaveLength(1);
});

it("allows long lines to use available space and never overflows on resize", () => {
	const s = session();
	const sample = "const message = '" + "🌍".repeat(33) + "';";
	const md = s.message(block(sample, "非常长的语言标记".repeat(10)));
	const wide = draw(md, 110);
	expect(wide.plain.some(row => row.includes(sample))).toBe(true);
	for (const width of [13, 17, 18, 19, 20, 21, 34, 43, 55, 78, 80, 81, 99]) {
		const { buttons } = draw(md, width);
		expect(buttons.length).toBe(width < 18 ? 0 : 1);
		if (buttons.length) {
			buttons[0].click();
			expect(s.copied.pop()).toBe(sample);
		}
	}
});

it("keeps Pi's rendered Mermaid diagrams intact without inline-code background or reading-width wrapping", () => {
	const s = session();
	const ink = (code: string, text: string) => `\x1b[${code}m${text}\x1b[0m`;
	const diagram = [
		ink("38;2;119;119;119", "┌────┐") + "   " + ink("38;2;119;119;119", "┌────┐"),
		ink("38;2;119;119;119", "│") + " " + ink("39", "用户") + " " + ink("38;2;119;119;119", "│") + "   " +
			ink("38;2;119;119;119", "│") + " " + ink("39", "Pi") + " " + ink("38;2;119;119;119", "│"),
		ink("38;2;119;119;119", "└────┘") + "   " + ink("38;2;119;119;119", "└────┘"),
	];
	const source = diagram.map(line => "`" + line + "`").join("  \n") + "\n";
	const { lines, plain } = draw(s.message(source), 132);
	expect(lines.join("\n")).not.toContain("\x1b[48;");
	expect(lines.join("\n")).toContain("\x1b[38;2;119;119;119m");
	expect(plain.slice(0, 3)).toEqual([
		" ┌────┐   ┌────┐", " │ 用户 │   │ Pi │", " └────┘   └────┘",
	]);
	const wide = ink("38;2;119;119;119", "┌" + "─".repeat(100) + "┐");
	const wrapped = draw(s.message("`" + wide + "`\n"), 132);
	expect(wrapped.plain[0]).toBe(" ┌" + "─".repeat(100) + "┐");
});

it("renders GitHub alert blockquotes with colored labels and normal body text", () => {
	const s = session();
	const source = [
		"> [!NOTE]",
		"> 补充**说明**。",
		"",
		"> [!WARNING]",
		"> 第一段",
		">",
		"> - 项一",
		"> - 项二",
		"",
		"> 普通引用",
	].join("\n");
	const { plain, lines } = draw(s.message(source), 80);
	expect(plain.slice(0, 2)).toEqual([" │ ℹ NOTE", " │ 补充说明。"]);
	expect(plain).toContain(" │ ⚠ WARNING");
	expect(plain).toContain(" │ 第一段");
	expect(plain).toContain(" │ - 项一");
	expect(plain).toContain(" │ 普通引用");
	expect(plain.join("")).not.toContain("[!NOTE]");
	expect(plain.join("")).not.toContain("[!WARNING]");
	expect(lines[0]).toContain("\x1b[");
	expect(plain[1]).toBe(" │ 补充说明。");
	const inline = session();
	expect(draw(inline.message("> [!TIP] 小技巧\n"), 80).plain[0]).toBe(" │ ✦ 小技巧");
	const obsidian = session();
	const source2 = [
		"> [!info] 自定义标题",
		"> 正文内容。",
		"",
		"> [!success] 完成",
		"> 全部通过。",
		"",
		"> [!faq]- Are callouts foldable?",
		"> Yes! Body.",
		"",
		"> [!danger] 危险",
		"> 不要这样做。",
		"",
		"> [!custom-type]",
		"> 未知类型按 note 样式。",
		"",
		"> [!question] 外层",
		"> > [!todo] 内层",
		"> > 内层正文",
	].join("\n");
	const out = draw(obsidian.message(source2), 80).plain;
	expect(out).toContain(" │ ℹ 自定义标题");
	expect(out).toContain(" │ 正文内容。");
	expect(out).toContain(" │ ✓ 完成");
	expect(out).toContain(" │ ? Are callouts foldable?");
	expect(out).toContain(" │ ⛔ 危险");
	expect(out).toContain(" │ ℹ CUSTOM-TYPE");
	expect(out.some(row => row.includes("☐ 内层"))).toBe(true);
	expect(out.join("")).not.toContain("[!");
});

it("keeps image fallbacks readable and leaves inline Markdown in its original paragraph", () => {
	const images = vi.fn(() => 0);
	const s = session({ images });
	const text = ["![](./a.png)", "![Caption](./b.png)", "Before ![inline](./c.png) after.", block("![](./d.png)")];
	const { plain } = draw(s.message(text.join("\n\n")));
	expect(plain.map(s => s.trim())).toEqual(expect.arrayContaining([
		"./a.png", "Caption", "Before inline after.", "![](./d.png)",
	]));
	expect(images).toHaveBeenCalledTimes(2);
});

it("retains another code renderer's custom lines when Pi's native borders are absent", () => {
	const s = session();
	const md = s.message(block("hello"), { ...theme, codeBlockBorder: () => "Other plugin" });
	const { plain, buttons } = draw(md);
	expect(plain.map(line => line.trim())).toEqual(["Other plugin", "hello", "Other plugin"]);
	expect(buttons.length).toBe(0);
});

it("copies fences inside numbered steps without list margins or display wrapping", () => {
	const s = session();
	const first = "const animal = 'cat';";
	const second = "\tprintf '夜里的灯塔'\n\n  echo $name";
	const source = [
		"1. Run it", "", "   ```ts", "   " + first, "   ```", "",
		"2. Then append", "", "   ```sh", ...second.split("\n").map(row => "   " + row), "   ```",
		"", block("end()"),
	].join("\n");
	const md = s.message(source);
	for (const width of [60, 32, 94]) {
		const { buttons, plain } = draw(md, width);
		expect(plain.some(line => line.includes("1. Run it"))).toBe(true);
		expect(plain.join("")).not.toContain("```");
		expect(buttons).toHaveLength(3);
		for (const button of buttons) button.click();
		expect(s.copied.splice(0)).toEqual([first, second, "end()"]);
	}
});

it("routes only assistant replies and keeps late clipboard feedback out of the next session", async () => {
	const flash = vi.fn();
	const notify = vi.fn();
	const screen = { mode: "fullscreen", flash, requestRender: vi.fn() };
	const ui = {
		theme: { appearance: "dark" }, notify,
		setWidget(_key: string, factory?: (tui: typeof screen) => void) { factory?.(screen); },
	};
	const ctx = { ui, cwd: ".", mode: "tui" };
	let transform!: MarkdownTransformer;
	const hooks = new Map<string, (event: unknown, context: typeof ctx) => void>();
	mdRenderer({
		registerMarkdownTransformer(fn: MarkdownTransformer) { transform = fn; },
		on(name: string, fn: (event: unknown, context: typeof ctx) => void) { hooks.set(name, fn); },
	} as unknown as ExtensionAPI);
	const start = () => hooks.get("session_start")!({}, ctx);
	const stop = () => hooks.get("session_shutdown")!({}, ctx);
	cleanups.push(stop);
	function message(messageType: "user" | "assistant" | "assistant-thinking" | "custom") {
		const text = block("copy me");
		return new Markdown(text, 1, 0, theme, undefined, {
			transform: (source, availableWidth) => {
				const result = transform(source, { messageType, isStreaming: false, availableWidth });
				expect(result).toEqual(text);
				return result;
			},
		});
	}

	start();
	const promptEvent = { systemPromptOptions: { promptGuidelines: [] as string[] } };
	const beforeStart = hooks.get("before_agent_start")!;
	beforeStart(promptEvent, { ...ctx, mode: "print" });
	expect(promptEvent.systemPromptOptions.promptGuidelines).toEqual([]);
	beforeStart(promptEvent, ctx);
	beforeStart(promptEvent, ctx);
	expect(promptEvent.systemPromptOptions.promptGuidelines).toEqual([
		expect.stringContaining("GitHub alerts and Obsidian callouts"),
	]);
	expect(promptEvent.systemPromptOptions.promptGuidelines[0]).toContain("Use callout blocks proactively");
	for (const role of ["user", "assistant-thinking", "custom"] as const) {
		expect(draw(message(role)).buttons).toHaveLength(0);
	}
	const original = draw(message("assistant")).buttons[0];
	let finish!: () => void;
	const pending = new Promise<void>(resolve => { finish = resolve; });
	vi.mocked(copyToClipboard).mockReturnValueOnce(pending);
	original.click();
	expect(copyToClipboard).toHaveBeenCalledWith("copy me");
	stop();
	start();
	finish();
	await pending;
	expect(flash).not.toHaveBeenCalled();
	expect(notify).not.toHaveBeenCalled();

	const current = draw(message("assistant")).buttons[0];
	vi.mocked(copyToClipboard).mockResolvedValueOnce();
	current.click();
	await Promise.resolve();
	expect(flash).toHaveBeenCalledWith("Code copied");
	expect(notify).not.toHaveBeenCalled();
	vi.mocked(copyToClipboard).mockRejectedValueOnce(new Error("offline"));
	current.click();
	await Promise.resolve();
	expect(notify).toHaveBeenCalledWith("Could not copy code", "error");
	expect(flash).toHaveBeenCalledTimes(1);
});

// Exercise mouse routing on the host's padded Markdown, including blank rows below the upload.
function figures() {
	const original = getCapabilities();
	setCapabilities({ ...original, images: "kitty" });
	const root = mkdtempSync(join(tmpdir(), "md-figures-"));
	cleanups.push(() => {
		setCapabilities(original);
		rmSync(root, { recursive: true, force: true });
	});
	const png = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64",
	);
	writeFileSync(join(root, "a.png"), png);
	const preview = vi.fn();
	return { ...session({ root, images: () => 22, preview }), preview, root };
}

function pointer(md: Markdown, x: number, y: number, width = 62) {
	function send(type: TuiMouseEvent["type"], change: Partial<TuiMouseEvent> = {}) {
		return (md as Component).handleMouse?.({
			type, button: "left", x, y, screenX: x, screenY: y, width, height: 40,
			ctrl: false, alt: false, shift: false, ...change,
		});
	}
	return { send, click() { send("press"); send("click"); } };
}

it("centers the caption under the actual image and opens only the drawn rectangle or its caption", () => {
	const s = figures();
	const md = s.message("Text\n\n![图一](a.png)\n\nMore\n\n" + block("sample"));
	const { lines, plain, buttons } = draw(md);
	const first = lines.findIndex(row => row.includes("\x1b_G"));
	const caption = plain.findIndex(row => row.includes("图一"));
	const columns = Number(/,c=(\d+)/.exec(lines[first])![1]);
	const x = lines[first].indexOf("\x1b_G");
	expect(first).toBeGreaterThan(0);
	expect(caption).toBeGreaterThan(first + 1);
	const titleCenter = visibleWidth(plain[caption].split("图一")[0]) + 2;
	expect(Math.abs(titleCenter - (x + columns / 2))).toBeLessThanOrEqual(2);
	for (const [col, row] of [[x, first], [x + columns - 1, caption - 1], [titleCenter, caption]]) {
		pointer(md, col, row).click();
	}
	expect(s.preview).toHaveBeenCalledTimes(3);
	for (const [col, row] of [[x + columns, first], [x + columns, caption], [x, caption + 1], [x, first - 1]]) {
		pointer(md, col, row).click();
	}
	expect(s.preview).toHaveBeenCalledTimes(3);
	buttons[0].click();
	expect(s.copied).toEqual(["sample"]);
});

it("wraps a long title at a natural pause and keeps both caption lines clickable", () => {
	const s = figures();
	const title = "查看文件路径，打开预览窗口";
	const md = s.message('![Alt](a.png "' + title + '")');
	const { plain } = draw(md);
	const first = plain.findIndex(row => row.includes("查看文件路径，"));
	expect(first).toBeGreaterThan(0);
	expect(plain[first + 1].trim()).toBe("打开预览窗口");
	pointer(md, 5, first).click();
	pointer(md, 5, first + 1).click();
	expect(s.preview.mock.calls.map(args => args[1])).toEqual([title, title]);
});

it("uses each image's own snapshot and ignores drags, modifiers, stale presses and missing images", () => {
	const s = figures();
	const md = s.message("![One](a.png)\n\n![Two](a.png)\n\n![Missing](missing.png)");
	const { plain, lines } = draw(md);
	const [first, second] = lines.flatMap((row, i) => row.includes("\x1b_G") ? [i] : []);
	const a = pointer(md, 4, first + 1);
	const b = pointer(md, 4, second);
	a.send("press", { shift: true });
	a.send("click");
	a.send("press");
	a.send("drag");
	a.send("click");
	a.send("press");
	b.send("click");
	b.send("press");
	b.send("click", { clickCount: 2 });
	pointer(md, 4, plain.findIndex(row => row.includes("Missing"))).click();
	expect(s.preview).not.toHaveBeenCalled();
	a.send("press");
	const { lines: narrow } = draw(md, 20);
	const image = narrow.findIndex(row => row.includes("\x1b_G"));
	pointer(md, 4, image + 1, 20).send("click");
	expect(s.preview).not.toHaveBeenCalled();
	draw(md);
	writeFileSync(join(s.root, "a.png"), "changed on disk");
	a.click();
	b.click();
	expect(s.preview.mock.calls.map(args => args[1])).toEqual(["One", "Two"]);
	expect(s.preview.mock.calls[0][0]).toContain("iVBORw0");
	s.dispose();
	a.click();
	expect(s.preview).toHaveBeenCalledTimes(2);
});

it("renders no false preview hints during streaming or on unsupported terminals", () => {
	const s = figures();
	const source = "![图像](a.png)";
	s.mode.streaming = true;
	const md = s.message(source);
	expect(draw(md).lines.join("")).not.toMatch(/⛶|\x1b_G/);
	s.mode.streaming = false;
	md.setText(source);
	expect(draw(md).plain.join("")).toContain("⛶");
	const normal = session({ root: s.root, images: () => 20, fullscreen: () => false });
	expect(draw(normal.message(source)).plain.join("")).not.toContain("⛶");
	setCapabilities({ ...getCapabilities(), images: "iterm2" });
	// iTerm2 sends a cursor-up sequence plus an OSC image, not a row of printable text.
	const inline = s.message(source).render(62);
	expect(inline.join("")).toContain("1337;File=");
	expect(inline.join("")).not.toContain("⛶");
	expect(stripTerminalSequences(inline.at(-1)!)).toContain("图像");
	setCapabilities({ ...getCapabilities(), images: null });
	const fallback = draw(s.message(source));
	expect(fallback.plain.map(text => text.trim())).toEqual(["图像"]);
});
it("opens an uncaptioned image without adding a fake caption or stealing the following line", () => {
	const s = figures();
	const md = s.message("![](a.png)\n\nFollowing text");
	const { plain, lines } = draw(md);
	const y = lines.findIndex(line => line.includes("\x1b_G"));
	expect(y).toBeGreaterThanOrEqual(0);
	expect(plain.join("")).not.toContain("⛶");
	pointer(md, 3, y + 1).click();
	pointer(md, 3, plain.findIndex(row => row.includes("Following text"))).click();
	expect(s.preview).toHaveBeenCalledTimes(1);
	expect(s.preview.mock.calls[0][1]).toBe("");
});

it("honors image settings and isolates closing a preview from a later session", () => {
	const s = figures();
	s.dispose();
	const shown: { panel: Component; hide: ReturnType<typeof vi.fn> }[] = [];
	let busy = false, showImages = true;
	const screen = {
		mode: "fullscreen", requestRender: vi.fn(), hasOverlay: () => busy,
		showOverlay(panel: Component) {
			const overlay = { panel, hide: vi.fn() };
			shown.push(overlay);
			return overlay;
		},
	};
	const ctx = {
		mode: "tui", cwd: s.root,
		ui: {
			theme: { appearance: "dark" },
			setWidget(_key: string, factory?: (tui: typeof screen) => void) { factory?.(screen); },
		},
	};
	let transform!: MarkdownTransformer;
	const hooks = new Map<string, (event: unknown, context: typeof ctx) => void>();
	mdRenderer({
		registerMarkdownTransformer(fn: MarkdownTransformer) { transform = fn; },
		getSettings: () => ({ terminal: { showImages } }),
		on(name: string, fn: (event: unknown, context: typeof ctx) => void) { hooks.set(name, fn); },
	} as unknown as ExtensionAPI);
	const start = () => hooks.get("session_start")!({}, ctx);
	const stop = () => hooks.get("session_shutdown")!({}, ctx);
	cleanups.push(stop);
	function picture() {
		const md = new Markdown("![Pic](a.png)", 1, 0, theme, undefined, {
			transform: (source, availableWidth) => transform(source, { messageType: "assistant", isStreaming: false, availableWidth }),
		});
		return pointer(md, 3, draw(md).lines.findIndex(line => line.includes("\x1b_G")));
	}
	start();
	const first = picture();
	busy = true;
	first.click();
	busy = false;
	showImages = false;
	first.click();
	expect(shown).toHaveLength(0);
	showImages = true;
	first.click();
	expect(shown).toHaveLength(1);
	start();
	expect(shown[0].hide).toHaveBeenCalledOnce();
	first.click();
	expect(shown).toHaveLength(1);
	picture().click();
	expect(shown).toHaveLength(2);
	shown[0].panel.handleInput!("\x1b");
	expect(shown[1].hide).not.toHaveBeenCalled();
	stop();
	expect(shown[1].hide).toHaveBeenCalledOnce();
});
