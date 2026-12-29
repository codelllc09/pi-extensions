// Keep hit targets in terminal cells, independent of theme escapes and glyph widths.
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";

const icons = { Copy: "⧉", Reply: "↩", Annotate: "✎", Fork: "⑂" };
export type Action = keyof typeof icons;
export type ReviewState = "absent" | "ready" | "opening" | "reviewing";
const allActions = Object.keys(icons) as Action[];
const basicActions = allActions.filter(action => action !== "Annotate");

export function bar(theme: Theme, review: () => ReviewState | undefined, click: (action: Action) => void): Component {
	let targets: { action: Action; start: number; end: number }[] = [];
	return {
		invalidate() {},
		render(width) {
			targets = [];
			const state = review();
			if (!state) return [];
			const actions = state === "absent" ? basicActions : allActions;
			const labels = actions.map(action => {
				if (action === "Annotate" && state === "opening") return "Opening…";
				if (action === "Annotate" && state === "reviewing") return "Editing…";
				return action;
			});
			const words = visibleWidth(labels.join(""));
			const glyphs = visibleWidth(actions.map(action => icons[action]).join(""));
			const gaps = actions.length - 1;
			const space = width - 2; // Leave one cell on each side.
			const roomy = space >= words + glyphs + actions.length + gaps * 4;
			const text = space >= words + gaps;
			const symbols = roomy || !text;
			const gap = roomy ? 4 : text ? 1 : 2;
			if (!text && space < glyphs + gaps * gap) return [];

			let line = " ";
			for (const [i, action] of actions.entries()) {
				if (i) line += " ".repeat(gap);
				const start = visibleWidth(line);
				if (symbols) line += theme.fg("accent", icons[action]);
				if (roomy) line += " ";
				if (text) line += theme.fg("muted", labels[i]);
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
