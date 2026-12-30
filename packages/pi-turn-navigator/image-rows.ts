// Pi 1.10–1.12 only restores top-clipped Kitty images in a full-width ScrollView.
// Its compositor also skips the right column if an image was painted first.
import {
	compositeTuiLine, getCapabilities, getPngDimensions, type ScrollView, type TUI, visibleWidth,
} from "@earendil-works/pi-tui";
import type { Rail } from "./rail.ts";

type Composite = (lines: string[], width: number, height: number) => string[];

export function preserveImages(
	tui: TUI, view: ScrollView, rail: Rail,
	readLines: () => readonly string[] | undefined, mounted: () => boolean,
) {
	if (getCapabilities().images !== "kitty") return;
	// Only install on this renderer and never replace another extension's hook.
	const renderer = tui as unknown as { compositeOverlays?: Composite };
	const original = renderer.compositeOverlays;
	if (typeof original !== "function" || Object.hasOwn(renderer, "compositeOverlays")) return;
	const { columns, side } = rail;
	const paint: Composite = (lines, width, height) => {
		if (rail.visibleAt(width) && mounted()) {
			const body = width - columns;
			if (view.scrollTop > 0 && !lines[0]?.includes("\x1b_G")) {
				const image = clippedImage(readLines(), view.scrollTop, view.viewportHeight);
				if (image) lines[0] = compositeTuiLine(lines[0] ?? "", image, side === "left" ? columns : 0, body, width);
			}
			if (side === "right") {
				let ticks: string[] | undefined;
				for (let y = 1; y < view.viewportHeight - 1; y++) {
					if (!lines[y]?.includes("\x1b_G")) continue;
					ticks ??= rail.render(columns);
					if (ticks[y]) lines[y] = compositeTuiLine(" ".repeat(body) + ticks[y], lines[y], 0, body, width);
				}
			}
		}
		// Let Pi hide any overlapping image before drawing a dialog or preview.
		return original.call(renderer, lines, width, height);
	};
	renderer.compositeOverlays = paint;
	return () => {
		if (renderer.compositeOverlays === paint) delete renderer.compositeOverlays;
	};
}

// Only reconstruct Pi's PNG upload, never replay surrounding text or control sequences.
export function clippedImage(lines: readonly string[] | undefined, top: number, height: number) {
	if (!lines || !height) return;
	// Bound work per scroll even in a transcript without images.
	const start = Math.max(0, top - Math.max(64, height));
	for (let row = top - 1; row >= start; row--) {
		const line = lines[row];
		if (!line?.includes("\x1b_G")) continue;
		const header = /\x1b_Ga=T,f=100,q=2,C=1,c=\d+,r=(\d+),i=\d+(,m=1)?;/.exec(line);
		if (!header) return;
		const rows = Number(header[1]);
		const hidden = top - row;
		if (hidden >= rows) return;
		const offset = header.index + header[0].length;
		const png = getPngDimensions(line.slice(offset, offset + 32));
		if (!png) return;
		// Every chunked upload must end in m=0 before Pi can place it.
		const payload = header[2]
			? /^[A-Za-z0-9+/=]+\x1b\\(?:\x1b_Gm=1;[A-Za-z0-9+/=]+\x1b\\)*\x1b_Gm=0;[A-Za-z0-9+/=]+\x1b\\/
			: /^[A-Za-z0-9+/=]+\x1b\\/;
		const data = payload.exec(line.slice(offset));
		if (!data) return;
		const shown = Math.min(height, rows - hidden);
		const y = Math.floor(png.heightPx * hidden / rows);
		const h = Math.ceil(png.heightPx * (hidden + shown) / rows) - y;
		const controls = header[0].slice(0, -1).replace(/,r=\d+/, "");
		const indent = visibleWidth(line.slice(0, header.index));
		return " ".repeat(indent) + controls + ",y=" + y + ",h=" + h + ",r=" + shown + ";" + data[0];
	}
}
