// Show observed statuses alongside plain paths and counts. Keep totals independent of the visible rows.
import type { Theme } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { recordToggle, type Clicks } from "./card.ts";
import type { Change } from "./stats.ts";

export function changeCard(
	data: unknown, theme: Theme, fold?: { expanded: boolean }, clicks: Clicks = {},
): Component | undefined {
	if (!Array.isArray(data)) return;
	const files = data.filter(validChange);
	if (!files.length) return;
	const preview = files.slice(0, 3);
	function badge(file: Change) {
		if (file.status === "new") return theme.fg("success", "NEW") + "  ";
		if (file.status === "modified") return theme.fg("warning", "MOD") + "  ";
		return "     ";
	}
	const dim = (s: string) => theme.fg("dim", s);
	const numbers = (counts: Change["counts"]) => counts
		? theme.fg("success", "+" + counts.added) + " " + theme.fg("error", "−" + counts.removed)
		: dim("—");
	const totals = { added: 0, removed: 0 };
	for (const { counts } of files) {
		if (counts) {
			totals.added += counts.added;
			totals.removed += counts.removed;
		}
	}
	const summary = files.every(file => file.counts) ? numbers(totals) : dim("—");
	const title = theme.bold(theme.fg("accent", "Changes · " + files.length));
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
			recordToggle(clicks, event);
			return { handled: true, render: true };
		},
		render(width) {
			const more = toggle?.expanded ? "▴ Show less" : "▸ " + (files.length - 3) + " more";
			const shown = toggle && !toggle.expanded ? preview : files;
			const w = Math.min(width, 80);
			const inner = w - 4;
			const framed = inner >= visibleWidth(title) + visibleWidth(summary) + 3;
			const rows = shown.map(file => {
				const counts = framed ? truncateToWidth(numbers(file.counts), inner - 3, "…") : numbers(file.counts);
				const space = (framed ? inner : w) - visibleWidth(counts) - 1;
				return { file, counts, space };
			});
			// Hidden rows cost no space. Either keep the entire status column or omit it.
			const showStatus = w >= 25 && rows.every(row => row.space >= 15)
				&& shown.some(file => file.status === "new" || file.status === "modified");
			const labels = rows.map(({ file, space }) => {
				const width = space - (showStatus ? 5 : 0);
				return { path: file.path, width, label: fitPath(file.path, width) };
			});
			distinguishPaths(labels);
			const rule = "─".repeat(Math.max(0, inner - visibleWidth(title) - visibleWidth(summary) - 3));
			const lines = [framed ? dim("╭─ ") + title + dim(" " + rule + " ") + summary + dim(" ╮") : title + " " + summary];
			for (const [i, { counts, file }] of rows.entries()) {
				const { label, width } = labels[i];
				const status = showStatus ? badge(file) : "";
				if (framed) {
					lines.push(dim("│ ") + status + truncateToWidth(label, width, "…", true) + " " + counts + dim(" │"));
				} else {
					lines.push(counts + " " + status + label);
				}
			}
			if (!framed) {
				if (toggle) {
					button = { row: lines.length, start: 0, end: Math.min(w, visibleWidth(more)) };
					lines.push(theme.fg("accent", more));
				}
				return lines.map(line => truncateToWidth(line, w, "…"));
			}
			if (toggle) {
				button = { row: lines.length, start: 2, end: 2 + Math.min(inner, visibleWidth(more)) };
				lines.push(dim("│ ") + theme.fg("accent", truncateToWidth(more, inner, "…", true)) + dim(" │"));
			}
			lines.push(dim("╰" + "─".repeat(w - 2) + "╯"));
			return lines;
		},
	};
}

function fitPath(path: string, width: number) {
	if (width < 1) return "";
	const total = visibleWidth(path);
	if (total <= width) return path;
	// Keep the project and filename visible when parallel trees share a long suffix.
	const head = width >= 12 ? sliceByColumn(path, 0, Math.floor(width / 3), true) : "";
	const tail = width - visibleWidth(head) - 1;
	return head + "…" + sliceByColumn(path, total - tail, tail, true);
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// If a shortened path hides the differing directory, shift the visible text to that directory.
function distinguishPaths(rows: { path: string; width: number; label: string }[]) {
	const groups = new Map<string, typeof rows>();
	for (const row of rows) {
		if (row.width < 6 || row.label === row.path) continue;
		const group = groups.get(row.label) ?? [];
		group.push(row);
		groups.set(row.label, group);
	}
	for (const group of groups.values()) {
		if (group.length < 2) continue;
		group.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
		for (const [i, row] of group.entries()) {
			const { path, width } = row;
			const shared = Math.max(commonPrefix(path, group[i - 1]?.path), commonPrefix(path, group[i + 1]?.path));
			const start = graphemes.segment(path).containing(shared)?.index ?? shared;
			const total = visibleWidth(path);
			if (visibleWidth(path.slice(start)) < width) {
				row.label = "…" + sliceByColumn(path, total - width + 1, width - 1, true);
				continue;
			}
			const part = sliceByColumn(path.slice(start), 0, Math.max(2, Math.floor(width / 3)), true);
			const head = (start ? "…" : "") + part;
			const tail = width - visibleWidth(head) - 1;
			row.label = head + "…" + sliceByColumn(path, total - tail, tail, true);
		}
	}
}

function commonPrefix(path: string, other = "") {
	let i = 0;
	while (i < path.length && path[i] === other[i]) i++;
	return i;
}

function validChange(value: unknown): value is Change {
	if (!value || typeof value !== "object" || !("path" in value) || !("counts" in value)) return false;
	const { path, counts } = value;
	if (typeof path !== "string" || !path || /[\p{Cc}\p{Bidi_Control}]/u.test(path)) return false;
	if (counts === null) return true;
	return typeof counts === "object" && "added" in counts && "removed" in counts
		&& [counts.added, counts.removed].every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0);
}
