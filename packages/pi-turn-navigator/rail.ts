// Cell geometry and mouse handling for the narrow strip beside the transcript.
import type { Component, OverlayHandle, ScrollView, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { preview, reset, type Palette } from "./preview.ts";
import { answerText, type Turn } from "./transcript.ts";

export type Side = "right" | "left";
const longTick = 4;

export function scale(count: number, height: number) {
	const size = Math.max(0, Math.min(count, height - 2));
	const top = Math.floor((height - size) / 2);
	return {
		size, top,
		turn(row: number) {
			if (row < top || row >= top + size) return -1;
			return Math.round((row - top) * (count - 1) / Math.max(1, size - 1));
		},
		row(index: number) {
			const slot = Math.round(index * (size - 1) / Math.max(1, count - 1));
			// Keep the first and last ticks available for jumping to either end.
			if (index > 0 && index < count - 1 && size > 2) return top + Math.max(1, Math.min(size - 2, slot));
			return top + slot;
		},
	};
}

interface Hover {
	columns: number;
	row: number;
	index: number;
	handle: OverlayHandle;
}

export class Rail implements Component {
	private turns: Turn[] = [];
	private height = 0;
	private active = -1;
	private hover?: Hover;
	private landing?: { top: number; prompt: Component };

	constructor(
		private tui: TUI,
		private view: ScrollView,
		readonly side: Side,
		private colors: () => Palette,
		private liveTime?: (turns: Turn[], index: number) => string | undefined,
	) {}

	// Use the measured viewport. The editor can grow or shrink while a draft is open.
	update(turns: Turn[]) {
		const height = this.view.viewportHeight;
		const active = this.currentTurn(turns);
		const changed = height !== this.height || turns.length !== this.turns.length || active !== this.active;
		const index = this.hover?.index;
		if (index !== undefined && (changed || this.hover?.columns !== this.tui.terminal.columns ||
			turns[index]?.prompt !== this.turns[index]?.prompt)) this.dismiss();
		this.height = height;
		this.turns = turns;
		this.active = active;
		if (changed) this.tui.requestRender();
	}

	private get hasTicks() {
		return this.turns.length >= 2 && this.height >= 6;
	}

	get columns() {
		// Leave two empty cells between the leftmost ticks and the transcript.
		return 1 + longTick + (this.side === "left" ? 2 : 0);
	}

	// Reserve space from the first frame, even before there are ticks to draw.
	fits(width: number) {
		return width - this.columns >= 48;
	}

	invalidate() {
		this.dismiss();
	}

	dismiss() {
		this.hover?.handle.hide();
		this.hover = undefined;
	}

	render(width: number) {
		if (!this.hasTicks || width < 2) return [];
		const colors = this.colors();
		const ticks = scale(this.turns.length, this.height);
		const current = ticks.row(this.active);
		const lines = Array<string>(this.height).fill("");
		const long = "━".repeat(Math.min(width - 1, longTick));
		for (let y = ticks.top; y < ticks.top + ticks.size; y++) {
			// Hover changes only the color. Length always tracks the reading position.
			const active = y === current;
			const color = active ? colors.current : this.hover?.row === y ? colors.hover : colors.tick;
			const mark = active ? long : "─";
			const tick = color + mark + reset;
			const gap = " ".repeat(width - mark.length - 1);
			lines[y] = this.side === "right" ? gap + tick + " " : " " + tick + gap;
		}
		return lines;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (!this.hasTicks || (!this.hover && this.tui.hasOverlay())) return;
		const ticks = scale(this.turns.length, this.height);
		// Several turns can share one tick. The long one always targets the exact turn.
		const target = event.y === ticks.row(this.active) ? this.active : ticks.turn(event.y);
		if (target < 0) {
			this.dismiss();
			return;
		}
		const selected = this.hover?.row === event.y ? this.hover.index : target;
		if (event.type === "move" || event.type === "wheel") {
			const delta = event.type === "wheel" ? Math.sign(event.wheelDelta ?? 0) : 0;
			const index = Math.max(0, Math.min(this.turns.length - 1, selected + delta));
			this.show(index, event.y);
			return { handled: true, render: false };
		}
		if (event.button !== "left") return;
		if (event.type === "press") return { capture: true };
		if (event.type === "click") {
			this.dismiss();
			if (selected === this.turns.length - 1) {
				this.view.scrollToEnd();
			} else {
				const turn = this.turns[selected];
				this.view.scrollTo(turn.row, { disableFollow: true });
				// Near the end the viewport may not have enough rows to top-align this turn.
				this.landing = { top: this.view.scrollTop, prompt: turn.prompt };
			}
			return { handled: true, render: true };
		}
	}

	private currentTurn(turns: Turn[]) {
		if (this.landing && !this.view.isFollowingEnd && this.landing.top === this.view.scrollTop) {
			const index = turns.findIndex(turn => turn.prompt === this.landing?.prompt);
			if (index >= 0) return index;
		}
		this.landing = undefined;
		if (this.view.isFollowingEnd) return turns.length - 1;
		return Math.max(0, turns.findLastIndex(turn => turn.row <= this.view.scrollTop + 1));
	}

	private show(index: number, row: number) {
		if (this.hover?.index === index && this.hover.row === row) return;
		this.dismiss();
		if (this.tui.hasOverlay()) return;
		const { columns } = this;
		const width = Math.min(48, this.tui.terminal.columns - columns - 3);
		if (width < 20) return;
		const { question } = this.turns[index];
		const timestamp = this.turns[index].timestamp ?? this.liveTime?.(this.turns, index);
		const answer = answerText(this.turns[index]);
		const lines = preview({ index, count: this.turns.length, question, timestamp, answer }, width, this.colors());
		const top = Math.max(0, Math.min(this.height - lines.length, row - Math.floor(lines.length / 2)));
		const col = this.side === "right" ? this.tui.terminal.columns - columns - 1 - width : columns + 1;
		const handle = this.tui.showOverlay({
			render: () => lines,
			invalidate() {},
			handleMouse: () => {
				this.dismiss();
				return { handled: true };
			},
		}, { row: top, col, width, nonCapturing: true });
		this.hover = { row, index, handle, columns: this.tui.terminal.columns };
	}
}
