// Use the real fullscreen renderer with in-memory terminal I/O.
import { readFileSync } from "node:fs";
import { initTheme, type Theme, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import {
	Container, getCapabilities, Image, ScrollView, setCapabilities, stripTerminalSequences, type Terminal, Text, TuiAltScreen, VStack,
} from "@earendil-works/pi-tui";
import { beforeAll, expect, it, vi } from "vitest";
import { attach } from "../turn-navigator.ts";

beforeAll(() => initTheme("dark", false));
const theme = { appearance: "dark", getColorMode: () => "truecolor" } as Theme;

class Screen extends TuiAltScreen {
	root() { return this.getMountedRoots()[0]; }
}

function fixture(prefix: string) {
	let send: (data: string) => void = () => {};
	const terminal = {
		columns: 100, rows: 23, showCursor() {}, hideCursor() {}, stop() {}, write() {},
		start(input: (data: string) => void) { send = input; },
	};
	const ui = new Screen(terminal as unknown as Terminal);
	const chat = new Container();
	const document = new Container();
	document.addChild(chat);
	for (let i = 1; i <= 12; i++) {
		chat.addChild(new UserMessageComponent(prefix + " " + i));
		chat.addChild(new Text("A long message ".repeat(18)));
	}
	const view = new ScrollView(document, { primary: true, follow: "end" });
	const dock = new VStack([new Text("unsent draft", 0, 0)]);
	const root = new VStack([{ component: view, grow: 1, basis: 0 }, dock]);
	ui.setLayoutRoot(root);
	ui.start();
	const screen = () => ui.getScreenLines().map(stripTerminalSequences).join("\n");
	async function render() {
		// Let the post-layout measurement settle on each frame.
		for (let i = 0; i < 3; i++) {
			ui.renderNow();
			await Promise.resolve();
		}
	}
	return { ui, root, view, chat, terminal, screen, render, send: (data: string) => send(data) };
}

it("isolates two active sessions, releases overlays and tolerates a queued frame at shutdown", async () => {
	const a = fixture("alpha");
	const b = fixture("beta");
	const stopA = attach(a.ui, theme, "right");
	const stopB = attach(b.ui, theme, "left");
	try {
		await a.render();
		await b.render();
		a.send("\x1b[<35;99;6M");
		b.send("\x1b[<35;2;6M");
		await a.render();
		await b.render();
		expect(a.screen()).toContain("alpha 1");
		expect(a.screen()).not.toContain("beta");
		expect(b.screen()).toContain("beta 1");
		expect(a.ui.hasOverlay()).toBe(true);
		expect(b.ui.hasOverlay()).toBe(true);
		a.ui.renderNow();
		stopA!();
		stopA!();
		await a.render();
		expect(a.ui.root()).toBe(a.root);
		expect(a.ui.hasOverlay()).toBe(false);
		expect(a.screen()).not.toContain("━━━━");
		expect(b.ui.hasOverlay()).toBe(true);
		const release = attach(a.ui, theme, "left");
		await a.render();
		expect(a.screen().match(/━━━━/g)).toHaveLength(1);
		stopB!();
		expect(b.ui.root()).toBe(b.root);
		release!();
	} finally {
		stopA?.();
		stopB?.();
		a.ui.stop();
		b.ui.stop();
	}
});

it("keeps native scroll tracking, clears stale previews on resize and drops replaced turns", async () => {
	const f = fixture("test");
	const detach = attach(f.ui, theme, "right");
	try {
		await f.render();
		const rows = () => f.screen().split("\n").flatMap((line, i) => line.includes("━━━━") ? [i] : []);
		expect(rows()).toEqual([16]);
		f.ui.scrollToTop();
		await f.render();
		expect(rows()).toEqual([5]);
		f.send("\x1b[<35;99;8M");
		await f.render();
		expect(f.ui.hasOverlay()).toBe(true);
		expect(rows()).toEqual([5]);
		expect(f.view.scrollTop).toBe(0);
		f.terminal.columns = 80;
		await f.render();
		expect(f.ui.hasOverlay()).toBe(false);
		f.chat.clear();
		f.chat.addChild(new UserMessageComponent("replacement"));
		await f.render();
		expect(f.screen()).toContain("replacement");
		expect(f.screen()).not.toContain("━━━━");
		expect(f.screen()).toContain("unsent draft");
	} finally {
		detach?.();
		f.ui.stop();
	}
});

it.each(["left", "right"] as const)("keeps the %s margin stable from the first frame, even without ticks", async side => {
	const f = fixture("test");
	f.chat.clear();
	f.view.setScrollbar("hidden");
	f.chat.addChild({ render: width => ["Start".padEnd(width - 1) + "|"], invalidate() {} });
	const detach = attach(f.ui, theme, side);
	try {
		const edges = () => {
			const line = f.screen().split("\n").find(line => line.includes("Start"));
			return [line?.indexOf("Start"), line?.indexOf("|")];
		};
		const expected = side === "left" ? [7, 99] : [0, 94];
		f.ui.renderNow();
		expect(edges()).toEqual(expected);
		await f.render();
		expect(edges()).toEqual(expected);
		f.chat.addChild(new UserMessageComponent("First"));
		await f.render();
		expect(edges()).toEqual(expected);
		expect(f.screen()).not.toContain("━━━━");
		f.send("\x1b[<35;" + (side === "left" ? 2 : 99) + ";11M");
		await f.render();
		expect(f.ui.hasOverlay()).toBe(false);
		f.chat.addChild(new UserMessageComponent("Second"));
		await f.render();
		expect(edges()).toEqual(expected);
		expect(f.screen()).toContain("━━━━");
		expect(f.screen()).toContain("unsent draft");

		f.terminal.rows = 6;
		await f.render();
		f.ui.scrollToTop();
		await f.render();
		expect(edges()).toEqual(expected);
		expect(f.screen()).not.toContain("━━━━");
		f.terminal.rows = 23;
		f.terminal.columns = 48;
		await f.render();
		expect(edges()).toEqual([0, 47]);
		f.terminal.columns = 100;
		await f.render();
		expect(edges()).toEqual(expected);
		detach?.();
		await f.render();
		expect(edges()).toEqual([0, 99]);
	} finally {
		detach?.();
		f.ui.stop();
	}
});

it("separates the left rail from Pi's scrollbar without changing the chosen setting", async () => {
	const f = fixture("question");
	f.view.setScrollbar("always");
	const detach = attach(f.ui, theme, "left");
	try {
		await f.render();
		const rows = () => f.screen().split("\n").slice(0, f.view.viewportHeight);
		expect(rows().every(line => /[│┃]$/.test(line))).toBe(true);
		expect(rows().some(line => line.startsWith(" ━━━━  "))).toBe(true);
		f.view.setScrollbar("hidden");
		await f.render();
		expect(rows().some(line => /[│┃]$/.test(line))).toBe(false);
		expect(rows().some(line => line.startsWith(" ━━━━  "))).toBe(true);
		f.terminal.columns = 54;
		await f.render();
		expect(f.screen()).not.toContain("━━━━");
		f.terminal.columns = 55;
		await f.render();
		expect(f.screen()).toContain(" ━━━━  ");
		detach?.();
		expect(f.view.scrollbar).toBe("hidden");
	} finally {
		detach?.();
		f.ui.stop();
	}
});

it.each(["left", "right"] as const)("keeps Kitty images and the %s reading mark visible when scrolling", async side => {
	const saved = getCapabilities();
	setCapabilities({ ...saved, images: "kitty" });
	const f = fixture("test");
	const png = readFileSync(new URL("../docs/images/turns.png", import.meta.url), "base64");
	const image = new Image(png, "image/png", { fallbackColor: text => text }, { maxWidthCells: 40, maxHeightCells: 12 });
	const header = (line: string) => /\x1b_G([^;]+);/.exec(line)?.[1];
	let detach: (() => void) | undefined;
	try {
		f.chat.clear();
		for (let i = 0; i < 16; i++) {
			f.chat.addChild(new UserMessageComponent("Question " + i));
			f.chat.addChild(i === 0 ? image : new Text("Answer " + i));
		}
		await f.render();
		f.ui.scrollToTop();
		await f.render();
		const anchor = f.ui.getScreenLines().findIndex(line => header(line));
		expect(anchor).toBe(3);
		f.view.scrollTo(anchor + 1);
		await f.render();
		const native = header(f.ui.getScreenLines()[0]);
		expect(native).toMatch(/,y=\d+,h=\d+,r=\d+/);

		detach = attach(f.ui, theme, side);
		expect(Object.hasOwn(f.ui, "compositeOverlays")).toBe(true);
		await f.render();
		expect(header(f.ui.getScreenLines()[0])).toBe(native);
		f.ui.scrollToTop();
		await f.render();
		const line = f.ui.getScreenLines()[anchor];
		expect(header(line)).toBeDefined();
		expect(stripTerminalSequences(line)).toContain("━━━━");
		f.view.scrollTo(anchor + 1);
		await f.render();
		expect(header(f.ui.getScreenLines()[0])).toBe(native);
		const dialog = f.ui.showOverlay({ render: () => ["test dialog"], invalidate() {} }, { row: 1, col: 10, width: 20 });
		await f.render();
		expect(f.screen()).toContain("test dialog");
		expect(header(f.ui.getScreenLines()[0])).toBeUndefined();
		dialog.hide();
		await f.render();
		expect(header(f.ui.getScreenLines()[0])).toBe(native);
		f.view.scrollTo(anchor + image.render(95).length);
		await f.render();
		expect(header(f.ui.getScreenLines()[0])).toBeUndefined();
		detach?.();
		expect(Object.hasOwn(f.ui, "compositeOverlays")).toBe(false);
	} finally {
		detach?.();
		f.ui.stop();
		setCapabilities(saved);
	}
});

it("does not take another extension's layout or restore over a later owner", () => {
	const f = fixture("test");
	try {
		const detach = attach(f.ui, theme, "left");
		expect(attach(f.ui, theme, "right")).toBeUndefined();
		const other = new Container();
		f.ui.setLayoutRoot(other);
		const mount = vi.spyOn(f.ui, "setLayoutRoot");
		detach!();
		expect(attach(f.ui, theme, "right")).toBeUndefined();
		expect(mount).not.toHaveBeenCalled();
		expect(f.ui.root()).toBe(other);
	} finally {
		f.ui.stop();
	}
});
