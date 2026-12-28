// Render plain paths and counts only. Honor Pi's native expansion state on replay too.
import type { EntryRenderOptions, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import type { Change } from "./stats.ts";

export function changeCard(data: unknown, options: EntryRenderOptions, theme: Theme): Component | undefined {
	if (!Array.isArray(data)) return;
	const files = data.filter(validChange);
	if (!files.length) return;
	const key = options.keyText("app.tools.expand");
	const shown = key && !options.expanded ? files.slice(0, 3) : files;
	const hidden = files.length - shown.length;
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
	const more = "▸ " + hidden + " more  ·  " + key + " to expand";
	return {
		invalidate() {},
		render(width) {
			const w = Math.min(width, 80);
			const inner = w - 4;
			if (inner < visibleWidth(title) + visibleWidth(summary) + 3) {
				const lines = [title + " " + summary, ...shown.map(file => numbers(file.counts) + " " + file.path)];
				if (hidden) lines.push(dim(more));
				return lines.map(line => truncateToWidth(line, w, "…"));
			}
			const rule = "─".repeat(inner - visibleWidth(title) - visibleWidth(summary) - 3);
			const lines = [dim("╭─ ") + title + dim(" " + rule + " ") + summary + dim(" ╮")];
			for (const file of shown) {
				const counts = truncateToWidth(numbers(file.counts), inner - 3, "…");
				const path = truncateToWidth(file.path, inner - visibleWidth(counts) - 1, "…", true);
				lines.push(dim("│ ") + path + " " + counts + dim(" │"));
			}
			if (hidden) lines.push(dim("│ " + truncateToWidth(more, inner, "…", true) + " │"));
			lines.push(dim("╰" + "─".repeat(w - 2) + "╯"));
			return lines;
		},
	};
}

function validChange(value: unknown): value is Change {
	if (!value || typeof value !== "object" || !("path" in value) || !("counts" in value)) return false;
	const { path, counts } = value;
	if (typeof path !== "string" || !path || /[\p{Cc}\p{Bidi_Control}]/u.test(path)) return false;
	if (counts === null) return true;
	return typeof counts === "object" && "added" in counts && "removed" in counts
		&& [counts.added, counts.removed].every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0);
}
