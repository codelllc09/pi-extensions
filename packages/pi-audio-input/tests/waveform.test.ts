import type { Theme } from "@earendil-works/pi-coding-agent";
import { rgbColor, sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { renderRecording, WAVE_STYLES } from "../src/audio/waveform.ts";

const theme = {
	colors: { border: rgbColor(80, 160, 210), text: rgbColor(224, 224, 224), borderMuted: rgbColor(90, 90, 90) },
	fg: (_: string, text: string) => text,
	style: (text: string) => text,
} as unknown as Theme;
const frame = { levels: [0, 1, 4, 7], seconds: 75 };

it.each(WAVE_STYLES)("keeps the %s preview beside the wave and outside both click targets", style => {
	const render = (text?: string) => renderRecording(theme, 96, style, "alt+m", frame, text);
	const blank = render("");
	const short = render("修改");
	const long = render("oldest ".repeat(12) + "函数 foo.ts");
	for (const strip of [blank, short, long]) {
		expect(strip.start).toBe(blank.start);
		expect(strip.end).toBe(blank.end);
		expect(strip.end).toBeGreaterThan(strip.start);
		expect(strip.pickerStart).toBe(blank.pickerStart);
		const row = strip.lines[Math.floor(strip.lines.length / 2)];
		expect(visibleWidth(row)).toBe(96);
		expect(sliceByColumn(row, strip.pickerStart, strip.pickerWidth)).toContain(`↻ ${style}`);
		expect(row).toContain("Alt+M stop   Esc cancel");
	}
	const row = long.lines[Math.floor(long.lines.length / 2)];
	const caption = sliceByColumn(row, long.end, long.pickerStart - long.end);
	expect(caption).toContain("…");
	expect(caption).toContain("函数 foo.ts");
	expect(caption).not.toContain("oldest ".repeat(3));
	expect(short.lines.join("")).toContain("修改");
	expect(render().end).toBeGreaterThan(blank.end);
});

it("keeps only the latest complete graphemes on one terminal line", () => {
	for (const width of [0, 1, 10, 20, 30, 45, 56, 69, 70, 79, 80, 81, 120, 180]) {
		const preview = "中".repeat(100) + "e\u0301👩‍💻";
		const { lines } = renderRecording(theme, width, "bars", "alt+m", frame, preview);
		expect(lines).toHaveLength(1);
		expect(visibleWidth(lines[0])).toBeLessThanOrEqual(width);
		if (width >= 30) expect(lines[0]).toContain("e\u0301👩‍💻");
	}
});

it("removes terminal escapes and line breaks from partial transcripts", () => {
	const { lines } = renderRecording(theme, 130, "mini", "alt+m", frame, "a\x1b[2Jb\n中\r\t文\u2028\u202eOK\x07");
	expect(lines[0]).toContain("ab 中 文 OK");
	expect(lines[0]).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
});
