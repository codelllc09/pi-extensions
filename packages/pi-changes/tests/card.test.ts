import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { changeCard } from "../card.ts";

const theme = { fg: (_key: string, text: string) => text, bold: (text: string) => text } as Theme;
const files = Array.from({ length: 7 }, (_, i) => ({
	path: "很長的專案名稱 ".repeat(2) + i + ".ts", counts: { added: i, removed: 1 },
}));

function render(data: unknown, expanded = false, key = "alt+e", width = 80) {
	return changeCard(data, { expanded, keyText: () => key, keyHint: () => "" }, theme)?.render(width);
}

it("counts hidden items, shows three rows and uses the configured Pi key", () => {
	const lines = render(files)!;
	expect(lines[0]).toContain("Changes · 7");
	expect(lines[0]).toContain("+21 −7");
	expect(lines[3]).toContain("2.ts");
	expect(lines[4]).toContain("4 more  ·  alt+e");
	expect(render(files, true)?.join("")).toContain("6.ts");
	expect(render(files, false, "")?.join("")).toContain("6.ts");
});

it("keeps both folded and expanded cards inside the viewport", () => {
	for (const expanded of [true, false]) {
		for (let w = 1; w <= 95; w++) {
			for (const line of render(files, expanded, "alt+e", w)!) {
				expect(visibleWidth(line)).toBeLessThanOrEqual(w);
			}
		}
	}
});

it("rejects unsafe replay data and does not present partial totals", () => {
	expect(render([null, { path: "a\x1b", counts: null }, { path: "b", counts: { added: -1 } }])).toBeUndefined();
	const lines = render([{ path: "x", counts: null }, ...files])!;
	expect(lines[0]).not.toContain("+21");
	expect(lines[1]).toContain("—");
});
