// Keep hit targets in terminal cells, independent of theme escapes and glyph widths.
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";

const icons = { Copy: "⧉", Reply: "↩", Annotate: "✎", Fork: "⑂" };
export type Action = keyof typeof icons;
export type ReviewState = "absent" | "ready" | "opening" | "reviewing";
const actions = Object.keys(icons) as Action[];

export function bar(theme: Theme, review: () => ReviewState | undefined, click: (action: Action) => void): Component {
	let targets: { action: Action; start: number; end: number }[] = [];
	return {
		invalidate() {},
		render(width) {
			targets = [];
			const state = review();
			if (!state) return [];
			const labels = actions.map(action => {
				if (action === "Annotate" && state === "opening") return "Opening…";
				if (action === "Annotate" && state === "reviewing") return "Editing…";
				return action;
			});
			const words = visibleWidth(labels.join(""));
			const glyphs = visibleWidth(Object.values(icons).join(""));
			const roomy = width >= words + glyphs + 18;
			const text = width >= words + 5;
			const symbols = roomy || !text;
			const gap = roomy ? 4 : text ? 1 : 2;
			if (!text && width < glyphs + 8) return [];

			let line = " ";
			for (const [i, action] of actions.entries()) {
				if (i) line += " ".repeat(gap);
				const start = visibleWidth(line);
				const disabled = action === "Annotate" && state === "absent";
				if (symbols) line += theme.fg(disabled ? "dim" : "accent", icons[action]);
				if (roomy) line += " ";
				if (text) line += theme.fg(disabled ? "dim" : "muted", labels[i]);
				const padding = gap > 1 ? 1 : 0;
				targets.push({ action, start: start - padding, end: visibleWidth(line) + padding });
			}
			return [line];
		},
		handleMouse(event) {
			if (event.button !== "left" || event.y !== 0 || event.shift || event.ctrl || event.alt) return;
			const hit = targets.find(t => event.x >= t.start && event.x < t.end);
			if (!hit) return;
			if (event.type === "press") return { handled: true, render: false };
			if (event.type !== "click") return;
			if ((event.clickCount ?? 1) === 1) click(hit.action);
			return { handled: true, render: false };
		},
	};
}
