// The preview contains display text only. Never replay terminal commands from a message.
import { stripVTControlCharacters } from "node:util";
import { backgroundAnsi, foregroundAnsi, rgbColor, type TerminalColorMode, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export const reset = "\x1b[0m";

export function palette(light: boolean, mode: TerminalColorMode) {
	const fg = (r: number, g: number, b: number) => foregroundAnsi(rgbColor(r, g, b), mode);
	return light ? {
		tick: fg(158, 161, 187), major: fg(112, 115, 144), current: fg(103, 69, 181),
		hover: fg(38, 36, 60), hint: fg(86, 89, 112), border: fg(148, 143, 176),
		bg: backgroundAnsi(rgbColor(240, 239, 250), mode),
	} : {
		tick: fg(91, 97, 132), major: fg(132, 141, 179), current: fg(189, 176, 252),
		hover: fg(227, 230, 255), hint: fg(163, 171, 196), border: fg(103, 108, 140),
		bg: backgroundAnsi(rgbColor(43, 45, 63), mode),
	};
}

export type Palette = ReturnType<typeof palette>;

export interface Preview {
	index: number;
	count: number;
	timestamp?: string;
	question: string;
	answer: string;
}

export function preview(data: Preview, width: number, colors: Palette) {
	const { border, bg, current, hover, hint } = colors;
	const room = width - 4;
	function line(text: string, color: string) {
		const value = truncateToWidth(text, room, "…");
		return border + "│" + bg + " " + color + value + " ".repeat(room - visibleWidth(value)) + " " +
			reset + border + "│" + reset;
	}
	const label = "Turn " + (data.index + 1) + " / " + data.count;
	const date = data.timestamp ? new Date(data.timestamp) : undefined;
	let header = label;
	if (date && Number.isFinite(date.getTime()) && room >= label.length + 6) {
		const time = String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
		header += time.padStart(room - label.length);
	}
	const prompt = wrapTextWithAnsi(plainText(data.question) || "…", room);
	const answer = plainText(data.answer);
	const rule = "─".repeat(width - 2);
	return [
		border + "╭" + rule + "╮" + reset,
		line(header, current),
		line(prompt[0], hover),
		...(prompt.length > 1 ? [line(prompt.length > 2 ? truncateToWidth(prompt[1], room - 1, "") + "…" : prompt[1], hover)] : []),
		...(answer ? [line(answer, hint)] : []),
		border + "╰" + rule + "╯" + reset,
	];
}

function plainText(text: string) {
	// Bound work even when hovering over a very large paste or reply.
	return stripVTControlCharacters(text.slice(0, 2048))
		.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
		.replace(/\s+/gu, " ").trim();
}
