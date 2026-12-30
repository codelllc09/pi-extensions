import { Container, ScrollView, stripTerminalSequences, type TUI, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import { palette, preview } from "../preview.ts";
import { Rail, scale, type Side } from "../rail.ts";

it("maps both endpoints and every available tick in either direction", () => {
	for (const count of [2, 3, 22, 23, 120, 10000]) {
		for (const height of [6, 9, 24, 105]) {
			const ticks = scale(count, height);
			expect(ticks.turn(ticks.top - 1)).toBe(-1);
			expect(ticks.turn(ticks.top + ticks.size)).toBe(-1);
			expect(ticks.turn(ticks.top)).toBe(0);
			expect(ticks.turn(ticks.top + ticks.size - 1)).toBe(count - 1);
			for (let i = ticks.top; i < ticks.top + ticks.size; i++) {
				expect(ticks.row(ticks.turn(i))).toBe(i);
			}
		}
	}
	expect(scale(0, 10).turn(5)).toBe(-1);
	expect(scale(1, 10).turn(4)).toBe(0);
});

it("keeps wide text inside the card, sanitizes control sequences and limits the excerpt", () => {
	const question = "\x1b[31m你好\x1b[0m \x1b]52;c;b2s=\x07" + "试验🙂 ".repeat(8000);
	for (const width of [20, 29, 45, 48]) {
		for (const light of [true, false]) {
			const lines = preview({
				index: 999, count: 10000, question, answer: "a\x00b\tc\n" + "👋".repeat(100),
				timestamp: new Date(2026, 0, 1, 9, 5).toISOString(),
			}, width, palette(light, light ? "256color" : "truecolor"));
			expect(lines).toHaveLength(6);
			expect(lines.every(line => visibleWidth(line) === width)).toBe(true);
			expect(lines.join("")).not.toMatch(/\x1b\]52|b2s=|\x00|\x07|\x1b\[31m|\t|\n/);
			expect(stripTerminalSequences(lines[2])).toContain("你好");
			if (width >= 29) expect(stripTerminalSequences(lines[1])).toContain("09:05");
		}
	}
});

function fixture(side: Side = "right") {
	const hide = vi.fn();
	const showOverlay = vi.fn(() => ({ hide }));
	const tui = {
		terminal: { columns: 100 }, showOverlay, hasOverlay: () => false, requestRender: vi.fn(),
	} as unknown as TUI;
	const view = new ScrollView(new Container(), { primary: true, follow: "end" });
	view.updateLayout(1200, 24, vi.fn());
	const rail = new Rail(tui, view, side, () => palette(false, "truecolor"));
	const turns = Array.from({ length: 120 }, (_, i) => ({
		prompt: new Container(), row: i * 10, question: "Question " + (i + 1),
	}));
	rail.update(turns);
	const mouse = (y: number, type: TuiMouseEvent["type"], wheelDelta?: number) =>
		rail.handleMouse({ y, type, button: "left", wheelDelta } as TuiMouseEvent);
	return { rail, view, mouse, turns, hide, showOverlay, tui };
}

it.each(["left", "right"] as const)("places the %s preview inward and jumps only on click", side => {
	const { rail, view, mouse, turns, hide, showOverlay } = fixture(side);
	expect(rail.render(5).every(line => visibleWidth(line) <= 5)).toBe(true);
	mouse(7, "move");
	expect(showOverlay).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
		col: side === "left" ? 6 : 46, width: 48, nonCapturing: true,
	}));
	mouse(7, "wheel", 10);
	mouse(7, "move");
	expect(showOverlay).toHaveBeenCalledTimes(2);
	expect(view.isFollowingEnd).toBe(true);
	mouse(7, "press");
	mouse(7, "click");
	rail.update(turns);
	expect(hide).toHaveBeenCalledTimes(2);
	expect(view.scrollTop).toBe(350);
	expect(view.isFollowingEnd).toBe(false);
	mouse(1, "click");
	expect(view.scrollTop).toBe(0);
	mouse(22, "click");
	expect(view.isFollowingEnd).toBe(true);
});

it("ignores blank space, drags, other overlays and an obsolete hover target", () => {
	const { rail, view, mouse, turns, hide, tui } = fixture();
	mouse(0, "click");
	mouse(3, "drag");
	expect(view.isFollowingEnd).toBe(true);
	mouse(7, "move");
	rail.update(turns.map(turn => ({ ...turn, prompt: new Container() })));
	expect(hide).toHaveBeenCalledOnce();
	tui.hasOverlay = () => true;
	mouse(7, "click");
	expect(view.isFollowingEnd).toBe(true);
	rail.update(turns.slice(0, 1));
	expect(rail.render(5)).toEqual([]);
});

it("highlights the selected near-end prompt until scrolling resumes", () => {
	const { rail, view, mouse, turns } = fixture();
	mouse(22, "wheel", -1);
	mouse(22, "click");
	rail.update(turns);
	expect(view.isFollowingEnd).toBe(false);
	expect(view.scrollTop).toBe(1176);
	expect(stripTerminalSequences(rail.render(5)[22])).toContain("━━━");
	view.scrollTo(0);
	rail.update(turns);
	expect(stripTerminalSequences(rail.render(5)[1])).toContain("━━━");
});
