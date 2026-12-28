import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { getOsc8LinkAtColumn, resetCapabilitiesCache, setCapabilities, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, it } from "vitest";
import { card, fileSize, formatSize } from "../card.ts";

const theme = {
	fg: (_key: string, s: string) => s,
	bold: (s: string) => s,
	underline: (s: string) => s,
} as Theme;
let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "artifacts-"));
	setCapabilities({ hyperlinks: true, images: null, trueColor: true });
});
afterEach(() => {
	resetCapabilitiesCache();
	rmSync(dir, { recursive: true, force: true });
});

it("links to the exact file and folder, escaping URL delimiters", () => {
	const path = join(dir, "demo (1)#%.gif");
	writeFileSync(path, "hello");
	const lines = card([{ label: "動圖", path }], theme).render(90);
	expect(stripTerminalSequences(lines[1])).toContain("5 B");
	expect(getOsc8LinkAtColumn(lines[1], 9)).toBe(pathToFileURL(path).href);
	expect(getOsc8LinkAtColumn(lines[2], 18)).toBe(pathToFileURL(dir).href);
	expect(getOsc8LinkAtColumn(lines[1], 76)).toBeUndefined();
	setCapabilities({ hyperlinks: false, images: null, trueColor: true });
	expect(card([{ label: "", path }], theme).render(70).join("")).not.toContain("\x1b]8;");
});

it("respects terminal width and closes truncated links", () => {
	const path = join(dir, "很長的文件名".repeat(6) + ".gif");
	writeFileSync(path, "");
	const item = card([{ label: "很長的説明".repeat(8), path }], theme);
	for (let w = 1; w <= 100; w++) {
		for (const line of item.render(w)) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(w);
			expect(getOsc8LinkAtColumn(line, w - 1)).toBeUndefined();
		}
	}
});

it("identifies missing files and directories without misleading links", () => {
	const path = join(dir, "missing.pdf");
	expect(fileSize(path)).toBeUndefined();
	expect(fileSize(dir)).toBeUndefined();
	const text = card([{ label: "", path }], theme).render(80).join("");
	expect(text).toContain("Unavailable");
	expect(text).not.toContain("\x1b]8;");
	expect([0, 1536, 239408].map(formatSize)).toEqual(["0 B", "1.5 KiB", "234 KiB"]);
});
