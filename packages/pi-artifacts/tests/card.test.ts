import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { type TuiMouseEvent, getOsc8LinkAtColumn, resetCapabilitiesCache, setCapabilities, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { card, fileSize, formatSize, shorten } from "../card.ts";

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

it("displays verified states in their own column and never repeats a model's status", () => {
	const files = [
		{ path: join(dir, "diary.txt"), label: "新建：日記", status: "new" as const },
		{ path: join(dir, "notes.md"), label: "新建：筆記", status: "modified" as const },
		{ path: join(dir, "list.txt"), label: "已修改：清單" },
		{ path: join(dir, "old.csv"), label: "Modified: old.csv", status: "new" as const },
		{ path: join(dir, "sample.js"), label: "新建用户指南" },
	];
	for (const file of files) writeFileSync(file.path, "hello");
	const colored = { ...theme, fg: (key: string, text: string) =>
		key === "success" ? "\x1b[32m" + text + "\x1b[0m" : key === "warning" ? "\x1b[33m" + text + "\x1b[0m" : text,
	} as Theme;
	const panel = card(files, colored);
	const lines = panel.render(80);
	const plain = lines.map(stripTerminalSequences);
	expect(lines[1]).toContain("\x1b[32mNEW");
	expect(lines[2]).toContain("\x1b[33mMOD");
	expect(plain[1]).toMatch(/NEW +TXT +diary\.txt +日記/);
	expect(plain[2]).toMatch(/MOD +MD +notes\.md +筆記/);
	expect(plain[3]).toMatch(/^│ +TXT +list\.txt +清單/);
	expect(plain[3].indexOf("list.txt")).toBe(plain[1].indexOf("diary.txt"));
	expect(plain[4].match(/old\.csv/g)).toHaveLength(1);
	expect(plain[5]).toContain("新建用户指南");
	expect(plain.join("")).not.toMatch(/新建：|已修改：|Modified:/);
	expect(getOsc8LinkAtColumn(lines[1], 3)).toBeUndefined();
	expect(getOsc8LinkAtColumn(lines[1], plain[1].indexOf("diary.txt"))).toBe(pathToFileURL(files[0].path).href);
	expect(files[0].label).toBe("新建：日記");
	for (let w = 1; w <= 100; w++) {
		for (const line of panel.render(w)) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(w);
			expect(getOsc8LinkAtColumn(line, w - 1)).toBeUndefined();
		}
	}
});

it.each([["甲", "乙"], ["👩‍🔬", "👩‍🚀"], ["🇨🇦", "🇨🇳"], ["Jose\u0301", "Jose\u0300"]])(
	"keeps %s and %s distinct in clipped folders with badges", (first, second) => {
		const files = [first, second].map(c => {
			const folder = join(dir, "資料", "客戶交付版-" + c, "出貨報告");
			mkdirSync(folder, { recursive: true });
			const path = join(folder, "README.md");
			writeFileSync(path, "hello");
			return { path, label: "本月銷售額彙總報告", status: "new" as const };
		});
		const panel = card(files, theme);
		for (let width = 18; width <= 80; width++) {
			const lines = panel.render(width).map(stripTerminalSequences);
			const folders = width < 32 ? [lines[3], lines[7]] : [lines[2], lines[5]];
			expect(folders[0], String(width)).not.toBe(folders[1]);
		}
	},
);

it("keeps a historical status beside a missing file in a small card", () => {
	const row = { path: join(dir, "missing.txt"), label: "", status: "modified" as const };
	for (const width of [18, 19, 20, 32, 80]) {
		const lines = card([row], theme).render(width).map(stripTerminalSequences).join("\n");
		expect(lines).toContain("MOD");
		expect(lines).toContain("Unavailable");
	}
});

it.each(["[NEW] 日記", "NEW - 日記", "建立：日記", "新建 日記", "已修改：日記"])(
	"removes a redundant or contradictory action from %s", label => {
		const path = join(dir, "diary.txt");
		writeFileSync(path, "hi");
		const lines = card([{ path, label, status: "modified" }], theme).render(80).map(stripTerminalSequences);
		expect(lines[1]).toContain("MOD");
		expect(lines[2]).toMatch(/^│ +日記 +·/);
	},
);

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

it("keeps the distinguishing directory and filename suffixes clickable", () => {
	const root = join(dir, "工作資料夾".repeat(4));
	const files = ["第一版", "修訂版"].map(folder => {
		const parent = join(root, folder);
		mkdirSync(parent, { recursive: true });
		const path = join(parent, "年度報告".repeat(6) + "-2026.pdf");
		writeFileSync(path, "text");
		return { path, label: "" };
	});
	const lines = card(files, theme).render(42);
	expect(stripTerminalSequences(lines[1])).toContain("2026.pdf");
	expect(stripTerminalSequences(lines[2])).toContain("第一版");
	expect(stripTerminalSequences(lines[5])).toContain("修訂版");
	expect(getOsc8LinkAtColumn(lines[1], 10)).toBe(pathToFileURL(files[0].path).href);
	expect(getOsc8LinkAtColumn(lines[5], 10)).toBe(pathToFileURL(join(root, "修訂版")).href);
});

it("keeps the differing directory visible for identical filenames deep in parallel trees", () => {
	const files = ["alpha", "beta", "parallel-version-1", "parallel-version-2"].map(name => {
		const folder = join(dir, "work", "reports", "2026", "spring", name, "staging", "docs", "android",
			"international", "generated", "extended", "release", "final", "reports");
		mkdirSync(folder, { recursive: true });
		const path = join(folder, "README.md");
		writeFileSync(path, "hello");
		return { path, label: "" };
	});
	files.push({ path: join(dir, "other", "older", "README.md"), label: "" });
	const panel = card(files, theme);
	const narrow = panel.render(17);
	expect(narrow).toHaveLength(files.length * 2);
	const folders = narrow.filter((_, i) => i % 2).map(stripTerminalSequences);
	expect(new Set(folders).size).toBe(files.length);
	for (const line of narrow) expect(visibleWidth(line)).toBeLessThanOrEqual(17);
	for (const width of [52, 80]) {
		const lines = panel.render(width);
		for (const [i, name] of ["alpha", "beta", "-1", "-2"].entries()) {
			expect(stripTerminalSequences(lines[2 + i * 3])).toContain(name);
			expect(getOsc8LinkAtColumn(lines[1 + i * 3], 9)).toBe(pathToFileURL(files[i].path).href);
			expect(getOsc8LinkAtColumn(lines[2 + i * 3], 9)).toBe(pathToFileURL(join(files[i].path, "..")).href);
		}
	}
});

it("keeps the quarter visible when long report names differ in the middle", () => {
	const files = ["Q2", "Q3"].map(id => {
		const path = join(dir, "新产品开发营业额预测报表_" + id + "_客户交付版_按地区分组_试算表与图表摘要.xlsx");
		writeFileSync(path, "hello");
		return { path, label: "" };
	});
	const panel = card(files, theme);
	for (const width of [18, 32, 42, 52, 62, 80]) {
		const lines = panel.render(width);
		const plain = lines.map(stripTerminalSequences).join("\n");
		expect(plain).toContain("Q2");
		expect(plain).toContain("Q3");
		expect(plain).not.toMatch(/地区分…地区分/);
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
	}
});

it.each([
	["甲", "乙"].map(key => "各项新产品开发营业额" + key + "客户交付版_按地区分组_试算表与图表摘要.xlsx"),
	["🐱", "😺"].map(key => "各项新产品开发营业额" + key + "客户交付版_按地区分组_试算表与图表摘要.xlsx"),
	["A", "B"].flatMap(key => [1, 2].map(version =>
		"新产品开发营业额预测报表_" + key + "_客户交付版_按地区分组_试算表与图表摘要_第" + version + "版.xlsx")),
].map(names => ({ names })))("keeps clipped file labels distinct (%#)", ({ names }) => {
	const files = names.map(name => ({ path: join(dir, name), label: "" }));
	for (const file of files) writeFileSync(file.path, "hello");
	const panel = card(files, theme);
	for (const width of [52, 62, 79, 80]) {
		const lines = panel.render(width).slice(1, -1).map(stripTerminalSequences);
		expect(new Set(lines).size).toBe(files.length);
	}
});

it("preserves file links and flags missing files in a narrow window", () => {
	const path = join(dir, "資料檔案.txt");
	writeFileSync(path, "text");
	const lines = card([{ path, label: "" }, { path: join(dir, "gone"), label: "" }], theme).render(17);
	expect(getOsc8LinkAtColumn(lines[0], 1)).toBe(pathToFileURL(path).href);
	expect(stripTerminalSequences(lines[1])).toContain("!");
	expect(lines[1]).not.toContain("\x1b]8;");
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

it.each([
	["日日熱食-專案簡介.docx", "日日熱食專案簡介 (docx)"],
	["日日熱食-專案簡報.pptx", "日日熱食專案簡報（PPTX）"],
	["demo_video.mp4", "Demo video"],
	["demo.pdf", "PDF"],
	["notes.md", "notes.md"],
	["01-工作計劃.txt", "工作計劃"],
])("omits the repeated label and separator for %s", (name, label) => {
	const path = join(dir, name);
	writeFileSync(path, "");
	const lines = card([{ label, path }], theme).render(80);
	expect(stripTerminalSequences(lines[1])).toContain(name);
	expect(stripTerminalSequences(lines[2])).not.toContain(" · ");
	expect(getOsc8LinkAtColumn(lines[2], 9)).toBe(pathToFileURL(dir).href);
});

it("keeps a label that adds information", () => {
	const path = join(dir, "日日熱食-專案簡報.pptx");
	const lines = card([{ label: "客戶版，含講者備註", path }], theme).render(80);
	expect(stripTerminalSequences(lines[2])).toContain("客戶版，含講者備註  ·  ");
});

it("links the shared folder once and aligns distinct descriptions beside filenames", () => {
	const files = [
		{ path: join(dir, "fruits.csv"), label: "水果價格 CSV" },
		{ path: join(dir, "profile.json"), label: "遊戲角色（JSON）" },
		{ path: join(dir, "data.csv"), label: "CSV 匯入範例" },
	];
	for (const file of files) writeFileSync(file.path, "hello");
	const panel = card(files, theme);
	const lines = panel.render(80);
	const plain = lines.map(stripTerminalSequences);
	expect(lines).toHaveLength(5);
	expect(getOsc8LinkAtColumn(lines[0], 18)).toBe(pathToFileURL(dir).href);
	expect(getOsc8LinkAtColumn(lines[1], 9)).toBe(pathToFileURL(files[0].path).href);
	expect(plain[1]).toMatch(/fruits\.csv +水果價格 +5 B/);
	expect(plain[2]).toMatch(/profile\.json +遊戲角色 +5 B/);
	expect(plain[3]).toContain("CSV 匯入範例");
	expect(plain[1].indexOf("水果")).toBe(plain[2].indexOf("遊戲"));
	expect(files[0].label).toBe("水果價格 CSV");
	for (let w = 1; w <= 100; w++) {
		for (const line of panel.render(w)) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(w);
			expect(getOsc8LinkAtColumn(line, w - 1)).toBeUndefined();
		}
	}
});

it("keeps short rows readable beside long linked names and missing files", () => {
	const path = join(dir, "週報".repeat(16) + ".pdf");
	writeFileSync(path, "");
	const lines = card([{ path, label: "" }, { path: join(dir, "a.md"), label: "說明" }], theme).render(80);
	expect(getOsc8LinkAtColumn(lines[1], 9)).toBe(pathToFileURL(path).href);
	expect(getOsc8LinkAtColumn(lines[1], 76)).toBeUndefined();
	expect(stripTerminalSequences(lines[2])).toMatch(/a\.md +說明 +Unavailable/);
	expect(getOsc8LinkAtColumn(lines[2], 9)).toBeUndefined();
});

it("checks hidden files before sharing the folder", () => {
	const files = ["a", "b", "c", join("other", "d")].map(name => ({ path: join(dir, name), label: "" }));
	const options = { expanded: false };
	const lines = card(files, theme, options).render(80).map(stripTerminalSequences);
	expect(lines[1]).toContain("Unavailable");
	expect(lines[2]).toContain(shorten(dir).slice(0, 8));
	expect(lines[3]).toContain("├");
});

it.each([15, 80])("toggles only on an unmodified left click on the control at %i columns", width => {
	const files = [1, 2, 3, 4, 5].map(i => ({ path: join(dir, i + ".pdf"), label: "" }));
	const fold = { expanded: false };
	const panel = card(files, theme, fold)!;
	const lines = panel.render(width);
	const y = lines.findIndex(line => line.includes("2 more"));
	expect(y).toBeGreaterThan(0);
	expect(lines.join("")).not.toContain("4.pdf");
	expect(lines.join("")).not.toContain("expand");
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
	const expanded = panel.render(80);
	expect(expanded.join("")).toContain("5.pdf");
	const less = expanded.findIndex(line => line.includes("Show less"));
	expect(less).toBeGreaterThan(y);
	panel.handleMouse!({ ...click, y: less, screenY: less });
	expect(panel.render(width)).toEqual(lines);
});

it.each([17, 80])("does not open a link moved under a double click at %i columns", width => {
	const files = ["first", "second", "third", "fourth.pdf"].map(name => ({ path: join(dir, name), label: "" }));
	for (const file of files) writeFileSync(file.path, "hello");
	const panel = card(files, theme, { expanded: false });
	const lines = panel.render(width);
	const y = lines.findIndex(line => line.includes("1 more"));
	const x = width === 80 ? 9 : 3;
	const click: TuiMouseEvent = {
		type: "click", button: "left", x, y, screenX: x, screenY: y,
		width, height: lines.length, alt: false, shift: false, ctrl: false,
	};
	const press = { ...click, type: "press" as const };
	const now = vi.spyOn(Date, "now").mockReturnValue(1000);
	try {
		panel.handleMouse!(press);
		panel.handleMouse!(click);
		expect(getOsc8LinkAtColumn(panel.render(width)[y], x)).toBe(pathToFileURL(files[3].path).href);
		now.mockReturnValue(1200);
		expect(panel.handleMouse!(press)?.handled).toBe(true);
		expect(panel.handleMouse!({ ...press, screenX: x + 1, x: x + 1 })).toBeUndefined();
		now.mockReturnValue(2000);
		expect(panel.handleMouse!(press)).toBeUndefined();
	} finally {
		now.mockRestore();
	}
});

it("keeps the second click out of a neighboring card in the same session", () => {
	const clicks = {};
	const files = Array.from({ length: 7 }, (_, i) => ({ path: join(dir, i + ".txt"), label: "" }));
	for (const file of files) writeFileSync(file.path, "hello");
	const one = card(files, theme, { expanded: true }, clicks);
	const two = card(files.slice(0, 3), theme, { expanded: false }, clicks);
	const otherSession = card(files, theme, { expanded: true });
	const y = one.render(80).findIndex(line => line.includes("Show less"));
	const click: TuiMouseEvent = {
		type: "click", button: "left", x: 9, y, screenX: 9, screenY: y,
		width: 80, height: 10, alt: false, shift: false, ctrl: false,
	};
	one.handleMouse!(click);
	expect(getOsc8LinkAtColumn(two.render(80)[1], 9)).toBe(pathToFileURL(files[0].path).href);
	const next = { ...click, type: "press" as const, y: 1 };
	expect(two.handleMouse!(next)?.handled).toBe(true);
	expect(otherSession.handleMouse!(next)).toBeUndefined();
	const fold = { expanded: false };
	const another = card(files, theme, fold, clicks);
	const button = another.render(80).findIndex(line => line.includes("4 more"));
	another.handleMouse!({ ...next, y: button });
	another.handleMouse!({ ...click, y: button });
	expect(fold.expanded).toBe(false);
});

it("keeps both component copies in sync when Pi rebuilds the same entry around a click", () => {
	const files = Array.from({ length: 10 }, (_, i) => ({
		path: join(dir, i + ".txt"), label: "", status: i === 9 ? "modified" as const : undefined,
	}));
	const fold = { expanded: false };
	const first = card(files, theme, fold);
	const rebuilt = card(files, theme, fold);
	const lines = first.render(80);
	expect(rebuilt.render(80)).toEqual(lines);
	const y = lines.findIndex(line => line.includes("7 more"));
	const click: TuiMouseEvent = {
		type: "click", button: "left", x: 3, y, screenX: 3, screenY: y,
		width: 80, height: lines.length, alt: false, shift: false, ctrl: false,
	};
	first.handleMouse!(click);
	const expanded = rebuilt.render(80);
	expect(expanded.join("")).toContain("9.txt");
	expect(expanded.join("")).toContain("MOD");
	expect(expanded).toEqual(first.render(80));
	const less = expanded.findIndex(line => line.includes("Show less"));
	rebuilt.handleMouse!({ ...click, y: less, screenY: less });
	expect(first.render(80)).toEqual(lines);
});

it("refreshes visible file sizes and links when expanding and collapsing", () => {
	const files = ["a", "b", "c", "d"].map(name => ({ path: join(dir, name), label: "" }));
	for (const file of files) writeFileSync(file.path, "a");
	const panel = card(files, theme, { expanded: false });
	function toggle(lines: readonly string[], label: string) {
		const y = lines.findIndex(line => line.includes(label));
		panel.handleMouse!({
			type: "click", button: "left", x: 3, y, screenX: 3, screenY: y,
			width: 80, height: lines.length, alt: false, shift: false, ctrl: false,
		});
		return panel.render(80);
	}
	const first = panel.render(80);
	expect(getOsc8LinkAtColumn(first[1], 9)).toBe(pathToFileURL(files[0].path).href);
	rmSync(files[0].path);
	writeFileSync(files[1].path, "longer");
	const open = toggle(first, "1 more");
	expect(open[1]).toContain("Unavailable");
	expect(getOsc8LinkAtColumn(open[1], 9)).toBeUndefined();
	expect(open[2]).toContain("6 B");
	writeFileSync(files[0].path, "back");
	const closed = toggle(open, "Show less");
	expect(closed[1]).toContain("4 B");
	expect(getOsc8LinkAtColumn(closed[1], 9)).toBe(pathToFileURL(files[0].path).href);
});

it("shows the whole list without a mouse and omits controls on short cards", () => {
	const files = [1, 2, 3, 4, 5].map(i => ({ path: join(dir, i + ".pdf"), label: "" }));
	const all = card(files, theme)!.render(80).join("");
	expect(all).toContain("5.pdf");
	expect(all).not.toContain("more");
	const short = card(files.slice(0, 3), theme, { expanded: false })!.render(80).join("");
	expect(short).not.toContain("more");
});
