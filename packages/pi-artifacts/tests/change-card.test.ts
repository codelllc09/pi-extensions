import { join } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { changeCard } from "../change-card.ts";

const theme = { fg: (_key: string, text: string) => text, bold: (text: string) => text } as Theme;
const files = Array.from({ length: 7 }, (_, i) => ({
	path: "很長的專案名稱 ".repeat(2) + i + ".ts", counts: { added: i, removed: 1 },
}));

function render(data: unknown, expanded = false, width = 80) {
	return changeCard(data, theme, { expanded })?.render(width);
}

it.each([15, 80])("toggles only on an unmodified left click on the control at %i columns", width => {
	const fold = { expanded: false };
	const clicks = {};
	const panel = changeCard(files, theme, fold, clicks)!;
	const lines = panel.render(width);
	const y = lines.findIndex(line => line.includes("4 more"));
	expect(y).toBeGreaterThan(0);
	expect(lines.join("")).not.toContain("6.ts");
	expect(lines[0]).toContain("Changes · 7");
	if (width === 80) expect(lines[0]).toContain("+21 −7");
	const click: TuiMouseEvent = {
		type: "click", button: "left", x: 3, y, screenX: 3, screenY: y,
		width, height: lines.length, alt: false, shift: false, ctrl: false,
	};
	for (const patch of [{ x: width - 1 }, { y: y - 1 }, { shift: true }, { button: "right" }, { type: "drag" }] as const) {
		expect(panel.handleMouse!({ ...click, ...patch })).toBeUndefined();
	}
	expect(panel.handleMouse!({ ...click, type: "press" })?.handled).toBe(true);
	expect(fold.expanded).toBe(false);
	expect(panel.handleMouse!(click)?.render).toBe(true);
	expect(clicks).toEqual({ last: { x: click.screenX, y: click.screenY, time: expect.any(Number) } });
	const expanded = panel.render(80);
	expect(expanded.join("")).toContain("6.ts");
	const less = expanded.findIndex(line => line.includes("Show less"));
	expect(less).toBeGreaterThan(y);
	panel.handleMouse!({ ...click, y: less });
	expect(panel.render(width)).toEqual(lines);
});

it("aligns known statuses, leaves unknown ones blank and keeps totals and width", () => {
	const data = [
		{ ...files[0], path: "a.ts", status: "new" },
		{ ...files[1], path: "b.ts", status: "modified" },
		{ ...files[2], path: "c.ts", status: "invalid" },
		{ ...files[3], path: "d.ts" },
	];
	const lines = render(data, true)!;
	expect(lines[0]).toContain("+6 −4");
	expect(lines[1]).toMatch(/^│ NEW +a\.ts/);
	expect(lines[2]).toMatch(/^│ MOD +b\.ts/);
	expect(lines[3].indexOf("c.ts")).toBe(lines[1].indexOf("a.ts"));
	expect(lines[4].indexOf("d.ts")).toBe(lines[1].indexOf("a.ts"));
	expect(lines.join("\n")).not.toContain("invalid");
	for (let w = 1; w <= 95; w++) {
		for (const line of render(data, true, w)!) expect(visibleWidth(line)).toBeLessThanOrEqual(w);
	}
});

it("keeps hidden statuses from taking space in a folded card", () => {
	const suffix = join("src", "components", "product-gallery", "controls", "filter-bar", "index.test.tsx");
	const rows = ["web", "app"].map(dir => ({ path: join(dir, suffix), counts: { added: 1, removed: 1 } }));
	const data = [...rows, { path: "foo", counts: null }, { path: "bar", counts: null, status: "modified" }];
	for (const expanded of [false, true]) {
		const lines = render(data, expanded, 80)!;
		expect(lines[1]).toContain("web");
		expect(lines[2]).toContain("app");
	}
});

it.each([
	["src", "module", "index.ts"],
	["src", "components", "product", "module-gallery", "controls", "filter-bar", "index.test.tsx"],
])("distinguishes a clipped path in the middle of %s (%#)", (...parts) => {
	const data = ["a", "b"].map(suffix => ({
		path: join(...parts.map(s => s === "module" || s === "product" ? s + "-" + suffix : s)),
		status: "modified", counts: { added: 2, removed: 0 },
	}));
	for (let width = 18; width <= 80; width++) {
		const lines = render(data, true, width)!;
		expect(lines[1], String(width)).not.toBe(lines[2]);
		const name = lines[1].split("…").join("");
		expect(name).not.toMatch(/gallery.+gallery|indindex/);
	}
});

it("does not hide the only distinguishing directory behind a badge", () => {
	const data = ["a", "b"].map(dir => ({
		path: join(dir, "index.ts"), status: "new", counts: { added: 2, removed: 0 },
	}));
	for (let width = 16; width <= 38; width++) {
		const lines = render(data, true, width)!;
		expect(lines[1], String(width)).not.toBe(lines[2]);
	}
});

it("shows the whole list without a mouse and omits controls on short cards", () => {
	const all = changeCard(files, theme)!.render(80).join("");
	expect(all).toContain("6.ts");
	expect(all).not.toContain("more");
	const short = changeCard(files.slice(0, 3), theme, { expanded: false })!.render(80).join("");
	expect(short).not.toContain("more");
});

it("keeps both folded and expanded cards inside the viewport", () => {
	for (const expanded of [true, false]) {
		for (let w = 1; w <= 95; w++) {
			for (const line of render(files, expanded, w)!) {
				expect(visibleWidth(line)).toBeLessThanOrEqual(w);
			}
		}
	}
});

it.each([17, 52, 80])("keeps distinct path suffixes at %i columns", width => {
	const path = "測試專案".repeat(12);
	const changes = ["a.ts", "b.ts"].map(name => ({ path: join(path, name), counts: { added: 1, removed: 0 } }));
	const lines = render(changes, false, width)!;
	expect(lines[1]).toContain("a.ts");
	expect(lines[2]).toContain("b.ts");
});

it("rejects unsafe replay data and does not present partial totals", () => {
	expect(render([null, { path: "a\x1b", counts: null }, { path: "b", counts: { added: -1 } }])).toBeUndefined();
	const lines = render([{ path: "x", counts: null }, ...files])!;
	expect(lines[0]).not.toContain("+21");
	expect(lines[1]).toContain("—");
});
