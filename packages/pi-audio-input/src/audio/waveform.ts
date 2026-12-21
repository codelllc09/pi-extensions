/** Translate a rolling window of levels into a theme-aware recording strip. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	mixColors, replaceControlCharacters, sliceByColumn, stripTerminalSequences, truncateToWidth, visibleWidth,
} from "@earendil-works/pi-tui";
import { WAVE_COLUMNS, type Waveform } from "./wav.ts";

// Each row maps the same eight levels to single-cell glyphs, quiet to loud.
const shapes = {
	dots:  ["    ⡀⡄⡆⡇", "⠂⠆⠇⡇⡇⡇⡇⡇", "    ⠁⠃⠇⡇"],
	dense: ["    ⣀⣤⣶⣿", "⠒⠶⠿⣿⣿⣿⣿⣿", "    ⠉⠛⠿⣿"],
	lines: ["    ╷╷││", "··││││││", "    ╵╵││"],
	bold:  ["    ╻╻┃┃", "··┃┃┃┃┃┃", "    ╹╹┃┃"],
	bars:  ["·▂▃▄▅▆▇█"],
	mini:  ["⠂⠂⠆⠆⠇⠇⡇⡇"],
};

export type WaveStyle = keyof typeof shapes;
export const WAVE_STYLES = Object.keys(shapes) as WaveStyle[];

export function renderRecording(
	theme: Theme, width: number, style: WaveStyle, shortcut: string, frame?: Waveform, preview?: string,
) {
	const { levels = [], seconds = 0 } = frame ?? {};
	const clock = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
	const dot = theme.fg("error", width >= 70 ? "  ● REC" : "●");
	const prefix = dot + theme.fg("text", `  ${clock}   `);
	const key = shortcut.replace(/(^|\+)[a-z]/g, part => part.toUpperCase());
	const hints = theme.fg("text", key) + theme.fg("muted", " stop   ") +
		theme.fg("text", "Esc") + theme.fg("muted", " cancel  ");
	const start = visibleWidth(prefix);
	const room = width - start;
	const controls = room >= visibleWidth(hints) + 18 ? hints : "";
	const picker = room - visibleWidth(controls) >= 32 ? theme.fg("dim", `↻ ${style.padEnd(5)}   `) : "";
	const suffix = picker + controls;
	const available = room - visibleWidth(suffix);
	const content = Math.max(0, available - (suffix ? 3 : 0));
	// Reserve room even between words so partial updates never move the click targets.
	const captions = preview !== undefined && content >= 14;
	const columns = Math.min(WAVE_COLUMNS, captions ? Math.floor(content * 0.4) : content);
	const caption = captions ? "  " + theme.fg("text", latestWords(preview, content - columns - 2)) : "";
	const end = start + columns;
	const middle = Math.floor(shapes[style].length / 2);
	const waves = draw(theme, style, levels, columns);
	const lines = waves.map((row, i) => {
		if (i !== middle) return " ".repeat(Math.min(start, width)) + row;
		const padding = " ".repeat(Math.max(0, available - columns - visibleWidth(caption)));
		return truncateToWidth(prefix + row + caption + padding + suffix, width);
	});
	return { lines, start, end, pickerStart: width - visibleWidth(suffix), pickerWidth: visibleWidth(picker) };
}

function latestWords(preview: string, width: number) {
	const text = replaceControlCharacters(stripTerminalSequences(preview))
		.replace(/[\p{Zl}\p{Zp}\p{Bidi_Control}]+/gu, " ").trim();
	const length = visibleWidth(text);
	if (length <= width) return text;
	return "…" + sliceByColumn(text, length - width + 1, width - 1, true);
}

function draw(theme: Theme, style: WaveStyle, levels: readonly number[], columns: number) {
	const glyphs = shapes[style];
	const rows = glyphs.map(() => "");
	const level = (i: number) => levels[levels.length - columns + i] ?? 0;
	// Group neighbouring columns so colour escapes grow by bands, not samples.
	for (let from = 0; from < columns;) {
		const silent = level(from) === 0;
		let to = from + 1;
		while (to < columns && to % 8 && (level(to) === 0) === silent) to++;
		const color = silent ? theme.colors.borderMuted :
			mixColors(theme.colors.border, theme.colors.text, (from + to) / (4 * columns), "srgb");
		for (let y = 0; y < rows.length; y++) {
			let run = "";
			for (let i = from; i < to; i++) run += glyphs[y][level(i)];
			rows[y] += run.trim() ? theme.style(run, { fg: color }) : run;
		}
		from = to;
	}
	return rows;
}
