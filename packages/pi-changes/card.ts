// Render plain paths and counts only. Keep totals independent of the visible rows.
import type { Theme } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, truncateToWidth, visibleWidth, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { Change } from "./stats.ts";

export function changeCard(
	data: unknown, theme: Theme, fold?: { expanded: boolean }, onToggle?: (event: TuiMouseEvent) => void,
): Component | undefined {
	if (!Array.isArray(data)) return;
	const files = data.filter(validChange);
	if (!files.length) return;
	const preview = files.slice(0, 3);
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
			onToggle?.(event);
			return { handled: true, render: true };
		},
		render(width) {
			const more = toggle?.expanded ? "▴ Show less" : "▸ " + (files.length - 3) + " more";
			const shown = toggle && !toggle.expanded ? preview : files;
			const w = Math.min(width, 80);
			const inner = w - 4;
			if (inner < visibleWidth(title) + visibleWidth(summary) + 3) {
				const lines = [title + " " + summary, ...shown.map(file => {
					const counts = numbers(file.counts);
					return counts + " " + fitPath(file.path, w - visibleWidth(counts) - 1);
				})];
				if (toggle) {
					button = { row: lines.length, start: 0, end: Math.min(w, visibleWidth(more)) };
					lines.push(theme.fg("accent", more));
				}
				return lines.map(line => truncateToWidth(line, w, "…"));
			}
			const rule = "─".repeat(inner - visibleWidth(title) - visibleWidth(summary) - 3);
			const lines = [dim("╭─ ") + title + dim(" " + rule + " ") + summary + dim(" ╮")];
			for (const file of shown) {
				const counts = truncateToWidth(numbers(file.counts), inner - 3, "…");
				const room = inner - visibleWidth(counts) - 1;
				const path = truncateToWidth(fitPath(file.path, room), room, "…", true);
				lines.push(dim("│ ") + path + " " + counts + dim(" │"));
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
	return total <= width ? path : "…" + sliceByColumn(path, total - width + 1, width - 1, true);
}

function validChange(value: unknown): value is Change {
	if (!value || typeof value !== "object" || !("path" in value) || !("counts" in value)) return false;
	const { path, counts } = value;
	if (typeof path !== "string" || !path || /[\p{Cc}\p{Bidi_Control}]/u.test(path)) return false;
	if (counts === null) return true;
	return typeof counts === "object" && "added" in counts && "removed" in counts
		&& [counts.added, counts.removed].every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0);
}
