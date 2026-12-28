// Refresh visible metadata on a fold change, never on every terminal frame.
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink, sliceByColumn, truncateToWidth, visibleWidth, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { pathKey, type Artifact } from "./declarations.ts";

export function fileSize(path: string): number | undefined {
	try {
		const stats = statSync(path);
		if (stats.isFile()) return stats.size;
	} catch {
		// A file may have been moved or removed since the reply was saved.
	}
}

// The next press can land in a different card after the transcript reflows.
export type Clicks = { last?: { x: number; y: number; time: number } };

export function recordToggle(clicks: Clicks, event: TuiMouseEvent) {
	clicks.last = { x: event.screenX, y: event.screenY, time: Date.now() };
}

export function card(files: Artifact[], theme: Theme, fold?: { expanded: boolean }, clicks: Clicks = {}): Component {
	const firstDir = files.length > 1 ? dirname(files[0].path) : "";
	const directoryKey = pathKey(firstDir);
	const shared = firstDir && files.every(file => pathKey(dirname(file.path)) === directoryKey) ? firstDir : "";
	function metadata({ path, label, status }: Artifact) {
		const name = basename(path);
		const ext = extname(name);
		const stem = basename(name, ext);
		const description = trimFormat(trimAction(label), ext);
		const key = labelKey(description);
		const unnumbered = stem.replace(/^\d{1,3}[\s._–—-]+/u, "");
		const redundant = !key || [stem, unnumbered, name, ext].some(part => key === labelKey(part));
		return { path, name, ext, status, size: fileSize(path), label: redundant ? "" : description };
	}
	const dim = (s: string) => theme.fg("dim", s);
	const accent = (s: string) => theme.fg("accent", s);
	const link = (text: string, path: string) => getCapabilities().hyperlinks
		? hyperlink(theme.underline(text), pathToFileURL(path).href)
		: text;
	const toggle = fold && files.length > 3 ? fold : undefined;
	const preview = files.slice(0, 3);
	let rows: ReturnType<typeof metadata>[] = [];
	let button: { row: number; start: number; end: number } | undefined;
	return {
		invalidate() {},
		handleMouse(event) {
			if (event.button !== "left" || event.shift || event.alt || event.ctrl) return;
			// A link or a different fold may have moved under the pointer.
			const last = clicks.last;
			if (last?.x === event.screenX && last.y === event.screenY && Date.now() - last.time <= 500) {
				return { handled: true, render: false };
			}
			if (!toggle || !button || event.y !== button.row || event.x < button.start || event.x >= button.end) return;
			// Pi sends a click only when the press was handled and the pointer did not drag.
			if (event.type === "press") return { handled: true, render: false };
			if (event.type !== "click") return;
			recordToggle(clicks, event);
			toggle.expanded = !toggle.expanded;
			return { handled: true, render: true };
		},
		render(width) {
			// A click can reach another component for this same entry during a Pi rebuild.
			const shown = toggle && !toggle.expanded ? preview : files;
			if (rows.length !== shown.length) rows = shown.map(metadata);
			const more = toggle?.expanded ? "▴ Show less" : "▸ " + (files.length - 3) + " more";
			const showStatus = rows.some(file => file.status === "new" || file.status === "modified");
			const fileLabel = clipper(rows.map(file => file.name));
			const folderLabel = clipper(rows.map(file => shorten(dirname(file.path))));
			const nameWidth = rows.reduce((max, file) => Math.max(max, visibleWidth(file.name)), 0);
			const w = Math.min(width, 80);
			if (w < 18) {
				const seen = new Set<string>();
				const repeated = new Set<string>();
				for (const { name } of rows) {
					if (seen.has(name)) repeated.add(name);
					seen.add(name);
				}
				const names: string[] = [];
				for (const file of rows) {
					const missing = file.size === undefined;
					if (missing) names.push(theme.fg("warning", truncateToWidth("! " + file.name, w)));
					else if (w < 2) names.push(truncateToWidth(file.name, w));
					else names.push(link(fileLabel(file.name, w - 1), file.path));
					if (w < 2 || !repeated.has(file.name)) continue;
					const folder = dirname(file.path);
					const label = dim(folderLabel(shorten(folder), w - 1));
					names.push(missing ? label : link(label, folder));
				}
				if (toggle) {
					button = { row: names.length, start: 0, end: Math.min(w, visibleWidth(more)) };
					names.push(truncateToWidth(accent(more), w));
				}
				return names;
			}
			const inner = w - 4;
			const title = "Files · " + files.length;
			const hint = w >= 32 ? " /artifacts " : "";
			const headerRoom = w - title.length - hint.length - 5;
			const compact = shared && w >= 42 && headerRoom >= 16;
			const column = Math.min(nameWidth, Math.floor(inner / 2));
			let header = dim("╭─ ") + theme.bold(accent(title)) + dim(" ");
			if (compact) {
				const directory = dim(fit(shorten(shared), headerRoom - 5));
				header += dim("── ") + (rows.some(file => file.size !== undefined) ? link(directory, shared) : directory) + " ";
			}
			const rule = "─".repeat(Math.max(0, w - visibleWidth(header) - hint.length - 1));
			const lines = [header + dim(rule + hint + "╮")];
			function row(left: string, right = "") {
				const available = inner - visibleWidth(right);
				const clipped = truncateToWidth(left, available, "…");
				const gap = " ".repeat(available - visibleWidth(clipped));
				return dim("│ ") + clipped + gap + right + dim(" │");
			}
			for (const [i, file] of rows.entries()) {
				if (i && !compact) lines.push(dim("├" + "─".repeat(w - 2) + "┤"));
				const { name, label, ext } = file;
				const kind = ext.slice(1).toUpperCase() || "FILE";
				const status = file.status === "new" ? theme.fg("success", "NEW")
					: file.status === "modified" ? theme.fg("warning", "MOD") : "   ";
				const type = w >= 42 ? accent(truncateToWidth(kind, 5, "…", true)) + "  " : "";
				const state = showStatus ? status + "  " : "";
				const besideSize = w >= 20 && w < 32;
				const badge = (besideSize ? "" : state) + type;
				const indent = " ".repeat(visibleWidth(badge));
				const missing = file.size === undefined;
				const size = file.size === undefined ? theme.fg("warning", "Unavailable") : dim(formatSize(file.size));
				const right = w >= 32 ? "  " + size : "";
				const display = fileLabel(name, inner - indent.length - visibleWidth(right));
				const filename = missing ? dim(display) : link(theme.bold(theme.fg("text", display)), file.path);
				if (compact) {
					const space = inner - indent.length - column - visibleWidth(size) - 4;
					const pad = column - visibleWidth(name);
					const description = label && pad >= 0 && space >= 4
						? " ".repeat(pad + 2) + theme.fg("muted", truncateToWidth(label, space, "…"))
						: "";
					lines.push(row(badge + filename + description, right));
					continue;
				}
				const folder = dirname(file.path);
				lines.push(row(badge + filename, right));
				if (w < 32) lines.push(row((besideSize ? state : "") + size));
				const room = inner - indent.length;
				const description = label && room >= 18
					? theme.fg("muted", truncateToWidth(label, room - 14, "…")) + dim("  ·  ")
					: "";
				const space = room - visibleWidth(description);
				const path = shorten(folder);
				const location = dim(folderLabel(path, space));
				lines.push(row(indent + description + (missing ? location : link(location, folder))));
			}
			if (toggle) {
				button = { row: lines.length, start: 2, end: 2 + Math.min(inner, visibleWidth(more)) };
				lines.push(row(accent(more)));
			}
			lines.push(dim("╰" + "─".repeat(w - 2) + "╯"));
			return lines;
		},
	};
}

// Compare only labels that would look identical at this width. Shift the clipped window
// to include their first difference while keeping the extension or last folder.
function clipper(values: string[]) {
	const unique = [...new Set(values)];
	const widths = new Map<number, Map<string, string>>();
	return (value: string, width: number) => {
		if (width < 8 || unique.length < 2 || visibleWidth(value) <= width) return fit(value, width);
		let labels = widths.get(width);
		if (!labels) {
			labels = new Map();
			const groups = new Map<string, string[]>();
			for (const text of unique) {
				const label = fit(text, width);
				const group = groups.get(label) ?? [];
				group.push(text);
				groups.set(label, group);
			}
			for (const [label, group] of groups) {
				if (group.length === 1) {
					labels.set(group[0], label);
					continue;
				}
				group.sort();
				for (const [i, text] of group.entries()) {
					const similar = Math.max(sharedWidth(text, group[i - 1]), sharedWidth(text, group[i + 1]));
					// Reserve two cells in the clipped head for the first differing glyph.
					const context = Math.min(Math.floor(width / 6), Math.floor((width - 1) / 3) - 2);
					const offset = Math.max(0, similar - context);
					const start = Math.min(offset, Math.max(0, visibleWidth(text) - width + 1));
					const rest = sliceByColumn(text, start, visibleWidth(text), true);
					labels.set(text, "…" + fit(rest, width - 1));
				}
			}
			widths.set(width, labels);
		}
		return labels.get(value)!;
	};
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function sharedWidth(text: string, other = "") {
	let i = 0;
	while (i < text.length && text[i] === other[i]) i++;
	// The first differing code unit can be inside one visible character.
	const start = graphemes.segment(text).containing(i)?.index ?? i;
	return visibleWidth(text.slice(0, start));
}

function fit(text: string, width: number) {
	const total = visibleWidth(text);
	if (total <= width) return text;
	const head = sliceByColumn(text, 0, Math.floor(width / 3), true);
	const tail = width - visibleWidth(head) - 1;
	return head + "…" + sliceByColumn(text, total - tail, tail, true);
}

// Suppress action prefixes in descriptions, including those saved by older versions.
function trimAction(label: string) {
	return label
		.replace(/^\[(?:new|mod|modified|created)\]\s*/i, "")
		.replace(/^已?(?:新建|新增|[创創]建|建立|修改|更新)(?:\s*[:：]|\s+|$)\s*/, "")
		.replace(/^(?:new|mod|added|created|modified|updated)\s*(?:[:：]|[-–—]\s|$)\s*/i, "");
}

// Strip a standalone format suffix only. Keep words like "JSON" inside a description.
function trimFormat(label: string, ext: string) {
	const suffix = /(?:\s([a-z0-9]+)|[(（]([a-z0-9]+)[)）])$/i.exec(label);
	return suffix && (suffix[1] ?? suffix[2]).toLowerCase() === ext.slice(1).toLowerCase()
		? label.slice(0, suffix.index).trimEnd() : label;
}

// Ignore common filename separators and formatting only when comparing labels.
function labelKey(text: string): string {
	return text.normalize("NFKC").toLowerCase().replace(/[\s._()–—-]+/gu, "");
}

export function shorten(path: string): string {
	const home = homedir();
	const key = pathKey(path);
	const root = pathKey(home);
	return key === root || key.startsWith(root + sep) ? "~" + path.slice(home.length) : path;
}

export function formatSize(bytes: number): string {
	let n = bytes;
	for (const unit of ["B", "KiB", "MiB", "GiB", "TiB"]) {
		if (n < 1024) return Number(n.toFixed(n < 10 ? 1 : 0)) + " " + unit;
		n /= 1024;
	}
	return bytes + " B";
}
