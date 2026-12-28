// Cache file metadata per card. Read folded files only on first expansion.
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink, sliceByColumn, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { pathKey, type Artifact } from "./declarations.ts";

export function fileSize(path: string): number | undefined {
	try {
		const stats = statSync(path);
		if (stats.isFile()) return stats.size;
	} catch {
		// A file may have been moved or removed since the reply was saved.
	}
}

export function card(files: Artifact[], theme: Theme, fold?: { expanded: boolean }): Component {
	const firstDir = files.length > 1 ? dirname(files[0].path) : "";
	const directoryKey = pathKey(firstDir);
	const shared = firstDir && files.every(file => pathKey(dirname(file.path)) === directoryKey) ? firstDir : "";
	function metadata({ path, label }: Artifact) {
		const name = basename(path);
		const ext = extname(name);
		const stem = basename(name, ext);
		const description = trimFormat(label, ext);
		const key = labelKey(description);
		const unnumbered = stem.replace(/^\d{1,3}[\s._–—-]+/u, "");
		const redundant = !key || [stem, unnumbered, name, ext].some(part => key === labelKey(part));
		return { path, name, ext, size: fileSize(path), label: redundant ? "" : description };
	}
	const preview = files.slice(0, 3).map(metadata);
	let all: typeof preview | undefined;
	const dim = (s: string) => theme.fg("dim", s);
	const accent = (s: string) => theme.fg("accent", s);
	const link = (text: string, path: string) => getCapabilities().hyperlinks
		? hyperlink(theme.underline(text), pathToFileURL(path).href)
		: text;
	const toggle = fold && files.length > 3 ? fold : undefined;
	let button: { row: number; start: number; end: number } | undefined;
	return {
		invalidate() {},
		handleMouse(event) {
			if (!toggle || !button || event.button !== "left" || event.shift || event.alt || event.ctrl) return;
			if (event.y !== button.row || event.x < button.start || event.x >= button.end) return;
			// Pi sends a click only when the press was handled and the pointer did not drag.
			if (event.type === "press") return { handled: true, render: false };
			if (event.type !== "click") return;
			toggle.expanded = !toggle.expanded;
			return { handled: true, render: true };
		},
		render(width) {
			const more = toggle?.expanded ? "▴ Show less" : "▸ " + (files.length - 3) + " more";
			const rows = toggle && !toggle.expanded ? preview : (all ??= preview.concat(files.slice(3).map(metadata)));
			const nameWidth = rows.reduce((max, file) => Math.max(max, visibleWidth(file.name)), 0);
			const w = Math.min(width, 80);
			if (w < 18) {
				const names = rows.map(file => {
					if (file.size === undefined) return theme.fg("warning", truncateToWidth("! " + file.name, w));
					if (w < 2) return truncateToWidth(file.name, w);
					return link(fit(file.name, w - 1), file.path);
				});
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
				const badge = w >= 42 ? accent(truncateToWidth(kind, 5, "…", true)) + "  " : "";
				const indent = " ".repeat(visibleWidth(badge));
				const missing = file.size === undefined;
				const size = file.size === undefined ? theme.fg("warning", "Unavailable") : dim(formatSize(file.size));
				const right = w >= 32 ? "  " + size : "";
				const display = fit(name, inner - indent.length - visibleWidth(right));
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
				if (w < 32) lines.push(row(size));
				const room = inner - indent.length;
				const description = label && room >= 18
					? theme.fg("muted", truncateToWidth(label, room - 14, "…")) + dim("  ·  ")
					: "";
				const location = dim(fit(shorten(folder), room - visibleWidth(description)));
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

// Keep the start and the distinguishing suffix, cutting only at terminal cell boundaries.
function fit(text: string, width: number) {
	const total = visibleWidth(text);
	if (total <= width) return text;
	const head = sliceByColumn(text, 0, Math.floor(width / 3), true);
	const tail = width - visibleWidth(head) - 1;
	return head + "…" + sliceByColumn(text, total - tail, tail, true);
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
