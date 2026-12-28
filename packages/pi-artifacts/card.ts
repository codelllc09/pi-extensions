// Build the file metadata once per card, outside Pi's render loop.
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { EntryRenderOptions, Theme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import type { Artifact } from "./declarations.ts";

export function fileSize(path: string): number | undefined {
	try {
		const stats = statSync(path);
		if (stats.isFile()) return stats.size;
	} catch {
		// A file may have been moved or removed since the reply was saved.
	}
}

export function card(files: Artifact[], theme: Theme, options?: EntryRenderOptions): Component {
	const key = options?.keyText("app.tools.expand");
	const shown = key && !options?.expanded ? files.slice(0, 3) : files;
	const hidden = files.length - shown.length;
	const more = hidden ? "▸ " + hidden + " more  ·  " + key + " to expand" : "";
	const firstDir = files.length > 1 ? dirname(files[0].path) : "";
	const shared = firstDir && files.every(file => dirname(file.path) === firstDir) ? firstDir : "";
	const rows = shown.map(({ path, label }) => {
		const name = basename(path);
		const ext = extname(name);
		const stem = basename(name, ext);
		const description = trimFormat(label, ext);
		const key = labelKey(description);
		const redundant = !key || key === labelKey(stem) || key === labelKey(name) || key === labelKey(ext);
		return { path, name, ext, size: fileSize(path), label: redundant ? "" : description };
	});
	const nameWidth = rows.reduce((max, file) => Math.max(max, visibleWidth(file.name)), 0);
	const dim = (s: string) => theme.fg("dim", s);
	const accent = (s: string) => theme.fg("accent", s);
	const link = (text: string, path: string) => getCapabilities().hyperlinks
		? hyperlink(theme.underline(text), pathToFileURL(path).href)
		: text;
	return {
		invalidate() {},
		render(width) {
			const w = Math.min(width, 80);
			if (w < 18) {
				const names = rows.map(row => truncateToWidth(row.name, w));
				if (hidden) names.push(truncateToWidth(more, w));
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
				const directory = dim(truncateToWidth(shorten(shared), headerRoom - 5, "…"));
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
				const filename = missing ? dim(name) : link(theme.bold(theme.fg("text", name)), file.path);
				if (compact) {
					const space = inner - indent.length - column - visibleWidth(size) - 4;
					const pad = column - visibleWidth(name);
					const description = label && pad >= 0 && space >= 4
						? " ".repeat(pad + 2) + theme.fg("muted", truncateToWidth(label, space, "…"))
						: "";
					lines.push(row(badge + filename + description, "  " + size));
					continue;
				}
				const folder = dirname(file.path);
				lines.push(row(badge + filename, w >= 32 ? "  " + size : ""));
				const directory = missing ? dim(shorten(folder)) : link(dim(shorten(folder)), folder);
				if (w < 32) lines.push(row(size));
				const room = inner - indent.length;
				const description = label && room >= 18
					? theme.fg("muted", truncateToWidth(label, room - 14, "…")) + dim("  ·  ")
					: "";
				lines.push(row(indent + description + directory));
			}
			if (hidden) lines.push(row(dim(more)));
			lines.push(dim("╰" + "─".repeat(w - 2) + "╯"));
			return lines;
		},
	};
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
	return path === home || path.startsWith(home + sep) ? "~" + path.slice(home.length) : path;
}

export function formatSize(bytes: number): string {
	let n = bytes;
	for (const unit of ["B", "KiB", "MiB", "GiB", "TiB"]) {
		if (n < 1024) return Number(n.toFixed(n < 10 ? 1 : 0)) + " " + unit;
		n /= 1024;
	}
	return bytes + " B";
}
