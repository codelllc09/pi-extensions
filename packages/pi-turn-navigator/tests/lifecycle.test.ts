// Use the real fullscreen renderer with in-memory terminal I/O.
import { initTheme, type Theme, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Container, ScrollView, stripTerminalSequences, type Terminal, Text, TuiAltScreen, VStack } from "@earendil-works/pi-tui";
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
