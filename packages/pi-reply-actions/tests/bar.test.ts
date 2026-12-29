import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import { bar, type ReviewState } from "../bar.ts";

const plain = { fg: (_color: string, text: string) => text } as Theme;
const click = (x: number, override: Partial<TuiMouseEvent> = {}) =>
	({ x, y: 0, type: "click", button: "left", ...override }) as TuiMouseEvent;

it("keeps all controls on one line and inside the terminal at every width", () => {
	for (const state of ["ready", "absent", "opening", "reviewing"] as const) {
		const row = bar(plain, () => state, vi.fn());
		for (let width = 0; width <= 100; width++) {
			const rendered = row.render(width);
			expect(rendered.length).toBeLessThanOrEqual(1);
			expect(visibleWidth(rendered[0] ?? "")).toBeLessThanOrEqual(width);
		}
	}
});

it("omits Annotate and maps all three remaining buttons correctly without Plannotator", () => {
	const run = vi.fn();
	const row = bar(plain, () => "absent", run);
	for (const [width, labels] of [
		[88, ["Copy", "Reply", "Fork"]],
		[20, ["Copy", "Reply", "Fork"]],
		[12, ["⧉", "↩", "⑂"]],
	] as const) {
		const [line] = row.render(width);
		expect(line).not.toMatch(/Annotate|✎/);
		for (const label of labels) {
			expect(line).toContain(label);
			row.handleMouse!(click(visibleWidth(line.slice(0, line.indexOf(label)))));
		}
		expect(run.mock.calls).toEqual([["Copy"], ["Reply"], ["Fork"]]);
		run.mockClear();
	}
});

it("measures hitboxes in visible cells, ignoring gaps, drags, modifiers and repeated clicks", () => {
	const run = vi.fn();
	const row = bar(plain, () => "ready", run);
	const [line] = row.render(90);
	const x = visibleWidth(line.slice(0, line.indexOf("Reply")));
	for (const event of [
		click(x, { type: "drag" }), click(x, { type: "release" }), click(x, { type: "wheel" }),
		click(x, { alt: true }), click(x, { ctrl: true }), click(x, { shift: true }), click(x, { y: 1 }),
		click(x, { button: "right" }), click(x, { clickCount: 2 }), click(line.indexOf("    ") + 1),
	]) row.handleMouse!(event);
	expect(row.handleMouse!(click(x, { type: "press" }))).toMatchObject({ handled: true });
	expect(run).not.toHaveBeenCalled();
	for (const action of ["Copy", "Reply", "Annotate", "Fork"]) {
		row.handleMouse!(click(visibleWidth(line.slice(0, line.indexOf(action)))));
		expect(run).toHaveBeenLastCalledWith(action);
	}
	expect(run).toHaveBeenCalledTimes(4);
});

it("keeps targets stable during review and drops stale targets after a resize", () => {
	let state: ReviewState | undefined;
	const run = vi.fn();
	const row = bar(plain, () => state, run);
	expect(row.render(80)).toEqual([]);
	state = "ready";
	const [line] = row.render(80);
	const fork = line.indexOf("Fork");
	for (state of ["opening", "reviewing", "ready"] as const) {
		expect(row.render(80)[0].indexOf("Fork")).toBe(fork);
	}
	row.render(16);
	row.handleMouse!(click(fork));
	expect(run).not.toHaveBeenCalled();
	const narrow = row.render(16)[0];
	row.handleMouse!(click(visibleWidth(narrow.slice(0, narrow.indexOf("↩")))));
	expect(run).toHaveBeenCalledWith("Reply");
	row.render(4);
	row.handleMouse!(click(1));
	expect(run).toHaveBeenCalledTimes(1);
});
