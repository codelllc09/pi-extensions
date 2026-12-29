// Minimal's six heading colors. The terminal owns the page background and font size.
import {
	backgroundAnsi, getTerminalColorMode, parseColor, styleText, truncateToWidth, visibleWidth,
	wrapTextWithAnsi, type MarkdownTheme,
} from "@earendil-works/pi-tui";

// Keep Minimal's hue order. Shift lightness where small terminal glyphs need more contrast.
const dark = {
	headings: ["#ec6979", "#d5763f", "#e5b567", "#a8c373", "#6c99bb", "#9e86c8"],
	surface: "#2b2b36", muted: "#aaaaaf", border: "#656574", link: "#91adbe", inline: "#dedee6",
};
const light = {
	headings: ["#d04255", "#b85626", "#946716", "#567b31", "#417699", "#7c60a8"],
	surface: "#f5f5f5", muted: "#696969", border: "#bcbcbc", link: "#547386", inline: "#5c5c5c",
};

// Forty full-width glyphs approximate a 40 em reading column.
export const readingWidth = 80;
export const copyLabel = "⧉ Copy";

export function minimal(base: MarkdownTheme, isLight: boolean) {
	const colors = isLight ? light : dark;
	const mode = getTerminalColorMode();
	const fg = (hex: string, text: string) => styleText(text, { fg: parseColor(hex) }, mode);
	const surface = backgroundAnsi(parseColor(colors.surface), mode);
	const bg = (text: string) => surface + text + "\x1b[49m";
	const muted = (text: string) => fg(colors.muted, text);
	const theme: MarkdownTheme = {
		...base,
		link: text => fg(colors.link, text),
		code: text => bg(fg(colors.inline, text)),
		quote: muted,
		quoteBorder: text => fg(colors.border, text),
		listBullet: muted,
		hr: text => fg(colors.border, text),
	};

	function heading(depth: number) {
		return (text: string) => fg(colors.headings[depth - 1] ?? colors.inline, depth <= 2 ? base.bold(text) : text);
	}

	function code(lang: string, lines: string[], width: number, anchor: string) {
		// Let long code use spare columns before wrapping.
		const needed = lines.reduce((n, row) => Math.max(n, visibleWidth(row) + 4), readingWidth);
		width = Math.min(width, needed);
		const button = anchor ? anchor + muted(copyLabel) : "";
		const available = width - 4 - visibleWidth(button);
		const title = truncateToWidth(lang || "code", Math.max(0, available - 1));
		const space = " ".repeat(Math.max(0, available - visibleWidth(title)));
		const panel = [bg("  " + muted(title) + space + button + "  ")];
		for (const line of lines) {
			for (const row of wrapTextWithAnsi(line, width - 4)) {
				const end = " ".repeat(Math.max(0, width - 2 - visibleWidth(row)));
				panel.push(bg("  " + row.replace(/\x1b\[(?:0|49)?m/g, reset => reset + surface) + end));
			}
		}
		return panel;
	}

	// One quiet strip directly beneath the picture, measured in terminal cells.
	function caption(label: string, columns: number, interactive: boolean) {
		if (!label) return [];
		const icon = interactive && columns >= 12 ? "⛶" : "";
		const inset = icon ? visibleWidth(icon) + 2 : 1;
		return captionLines(label, columns - inset * 2).map((line, index) => {
			const text = line.trim();
			const spare = Math.max(0, columns - visibleWidth(text));
			const left = Math.floor(spare / 2);
			const hint = !index && icon ? fg(colors.link, icon) + " " : "";
			return bg(" ".repeat(left) + muted(text) + " ".repeat(Math.max(0, spare - left - visibleWidth(hint))) + hint);
		});
	}

	return { theme, heading, code, muted, caption };
}

// For two lines, prefer a balanced break at punctuation over cutting a phrase in half.
function captionLines(label: string, width: number) {
	const rows = wrapTextWithAnsi(label, width);
	if (rows.length !== 2) return rows;
	let best = rows;
	let longest = width + 1;
	for (const pause of label.matchAll(/[，。；！？]|[,;!?](?= )/gu)) {
		const at = pause.index + 1;
		const left = label.slice(0, at);
		const right = label.slice(at).trimStart();
		const size = Math.max(visibleWidth(left), visibleWidth(right));
		if (right && size < longest) {
			best = [left, right];
			longest = size;
		}
	}
	return best;
}
