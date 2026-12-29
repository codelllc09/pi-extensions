// Follow pi-img-paste's controls, using Pi's already validated Kitty upload as the source.
import {
	getCellDimensions, getPngDimensions, matchesKey, truncateToWidth, visibleWidth, type Component, type TUI,
} from "@earendil-works/pi-tui";

const levels = [1, 1.25, 1.5, 2, 2.5, 3, 4];
type Point = { x: number; y: number };
type Size = { widthPx: number; heightPx: number };

export function viewer(tui: TUI, upload: string, title: string, close: () => void): Component | undefined {
	const header = /^\x1b_G([^;]*);/.exec(upload);
	if (!header) return;
	// Kitty receives PNG even for JPEGs. Use the converted size, including EXIF rotation.
	const data = upload.slice(header[0].length);
	const size = getPngDimensions(data.slice(0, 32));
	if (!size?.widthPx || !size.heightPx) return;
	const controls = header[1].replace(/,[cr]=\d+/g, "");
	const { widthPx, heightPx } = size;
	let level = 0;
	let center = { x: 0.5, y: 0.5 };
	let frame: ReturnType<typeof viewport> | undefined;
	let drag: Point | undefined;
	let cached: { prefix: string; line: string } | undefined;

	function zoom(next: number) {
		next = clamp(next, 0, levels.length - 1);
		if (next === level) return;
		level = next;
		if (!level) center = { x: 0.5, y: 0.5 };
		tui.requestRender();
	}

	function pan(dx: number, dy: number) {
		if (!level || !frame) return;
		const { crop, columns, rows } = frame;
		// Several drag events can arrive before the next paint. Move the pending center.
		function move(position: number, delta: number, visible: number) {
			const min = visible / 2, max = 1 - min;
			return clamp(clamp(position, min, max) + delta * visible, min, max);
		}
		center = {
			x: move(center.x, dx / columns, crop.width / widthPx),
			y: move(center.y, dy / rows, crop.height / heightPx),
		};
		tui.requestRender();
	}

	return {
		invalidate() { frame = undefined; },
		render(width) {
			const height = Math.max(1, tui.terminal.rows);
			const lines = Array<string>(height).fill("");
			lines[0] = headerLine(width, title, widthPx + "×" + heightPx, levels[level]);
			frame = undefined;
			if (height < 4 || width < 3) return lines;
			frame = viewport(size, width, height, levels[level], center);
			const { x, y, columns, rows, crop } = frame;
			// Keep Pi's upload ID and all chunks intact. Only change the placement.
			const prefix = " ".repeat(x) + "\x1b_G" + controls + ",c=" + columns + ",r=" + rows +
				",x=" + crop.x + ",y=" + crop.y + ",w=" + crop.width + ",h=" + crop.height + ";";
			if (cached?.prefix !== prefix) cached = { prefix, line: prefix + data };
			lines[y] = cached.line;
			const help = width >= 46 ? "Wheel / +/- Zoom   0 Fit   Drag / arrows Pan" : "+/- Zoom   0 Fit   Arrows Pan";
			lines[height - 1] = " ".repeat(Math.max(0, Math.floor((width - help.length) / 2))) + truncateToWidth(help, width);
			return lines;
		},
		handleInput(key) {
			if (matchesKey(key, "escape")) close();
			else if (matchesKey(key, "+") || matchesKey(key, "=")) zoom(level + 1);
			else if (matchesKey(key, "-")) zoom(level - 1);
			else if (matchesKey(key, "0")) zoom(0);
			else if (matchesKey(key, "left")) pan(-4, 0);
			else if (matchesKey(key, "right")) pan(4, 0);
			else if (matchesKey(key, "up")) pan(0, -2);
			else if (matchesKey(key, "down")) pan(0, 2);
		},
		handleMouse(event) {
			const { x, y } = event;
			const inside = frame && x >= frame.x && x < frame.x + frame.columns && y >= frame.y && y < frame.y + frame.rows;
			if (event.type === "wheel" && event.wheelDelta) zoom(level + (event.wheelDelta < 0 ? 1 : -1));
			else if (event.type === "press" && event.button === "left" && inside) drag = { x, y };
			else if (event.type === "drag" && drag) {
				pan(drag.x - x, drag.y - y);
				drag = { x, y };
			} else if (event.type === "release") drag = undefined;
			else if (event.type === "click" && event.button === "left" && !inside) close();
			return { handled: true, render: false };
		},
	};
}

function headerLine(width: number, title: string, dimensions: string, zoom: number) {
	const action = zoom * 100 + "%   Esc to close";
	if (width < 24) return truncateToWidth(action, width);
	const status = width >= 50 ? dimensions + "   " + action : action;
	const left = truncateToWidth(title || "Image", width - status.length - 4);
	const gap = width - visibleWidth(left) - visibleWidth(status) - 2;
	return " " + left + " ".repeat(Math.max(0, gap)) + status;
}

function clamp(n: number, min: number, max: number) {
	return Math.min(max, Math.max(min, n));
}

// Fit the full frame at 100%. Pan in source pixels to avoid stretching near the edges.
export function viewport(size: Size, width: number, height: number, zoom: number, center: Point) {
	const cell = getCellDimensions();
	const available = { x: width - 2, y: height - 3 };
	const scale = zoom * Math.min(available.x * cell.widthPx / size.widthPx, available.y * cell.heightPx / size.heightPx);
	function axis(pixels: number, cellSize: number, count: number, position: number) {
		const length = zoom === 1 ? pixels : clamp(Math.floor(count * cellSize / scale), 1, pixels);
		const offset = clamp(Math.round(position * pixels - length / 2), 0, pixels - length);
		return { length, offset, cells: clamp(Math.round(length * scale / cellSize), 1, count) };
	}
	const h = axis(size.widthPx, cell.widthPx, available.x, center.x);
	const v = axis(size.heightPx, cell.heightPx, available.y, center.y);
	return {
		x: Math.floor((width - h.cells) / 2), y: Math.floor((height - v.cells) / 2),
		columns: h.cells, rows: v.cells,
		crop: { x: h.offset, y: v.offset, width: h.length, height: v.length },
	};
}
