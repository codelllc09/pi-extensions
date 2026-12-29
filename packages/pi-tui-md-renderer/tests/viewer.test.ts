// Inspect Pi's actual Kitty placement controls without needing a window or decoding pixels.
import {
	encodeKitty, getCellDimensions, stripTerminalSequences, visibleWidth, type TUI, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import { viewer, viewport } from "../viewer.ts";

function setup() {
	const png = Buffer.alloc(6400);
	png.writeUInt32BE(0x89504e47, 0);
	png.writeUInt32BE(1004, 16);
	png.writeUInt32BE(436, 20);
	const upload = encodeKitty(png.toString("base64"), { columns: 60, rows: 12, imageId: 42, moveCursor: false });
	const close = vi.fn();
	const screen = { terminal: { rows: 32 }, requestRender: vi.fn() } as unknown as TUI;
	const panel = viewer(screen, upload, "图解 · Preview", close)!;
	const draw = () => {
		const lines = panel.render(88);
		const line = lines.find(s => s.includes("\x1b_G"))!;
		const field = (name: string) => Number(new RegExp("," + name + "=(\\d+)").exec(line)![1]);
		return { title: stripTerminalSequences(lines[0]), x: field("x"), w: field("w"), line };
	};
	const key = (key: string) => panel.handleInput!(key);
	const mouse = (type: TuiMouseEvent["type"], x: number, y: number, wheelDelta?: number) => {
		panel.handleMouse!({ type, x, y, width: 88, height: 32, screenX: x, screenY: y, wheelDelta,
			button: "left", ctrl: false, shift: false, alt: false });
	};
	return { panel, screen, draw, key, mouse, close, upload };
}

it("uses a native multi-chunk upload and preserves it across all zoom levels", () => {
	const { draw, key, mouse, close, upload } = setup();
	const fit = draw();
	expect(fit.title).toContain("图解 · Preview");
	expect(fit.w).toBe(1004);
	expect(fit.x).toBe(0);
	mouse("wheel", 20, 16, -1);
	expect(draw().title).toContain("125%");
	key("+");
	expect(draw().title).toContain("150%");
	key("-");
	expect(draw().title).toContain("125%");
	for (let i = 0; i < 9; i++) key("=");
	const zoom = draw();
	expect(zoom.title).toContain("400%");
	expect(zoom.line).toContain(",i=42");
	expect(zoom.line.slice(zoom.line.indexOf(";"))).toBe(upload.slice(upload.indexOf(";")));
	expect(zoom.w).toBeLessThan(fit.w);
	mouse("wheel", 20, 16, 1);
	expect(draw().title).toContain("300%");
	key("0");
	expect(draw()).toEqual(fit);
	mouse("click", 44, 16);
	expect(close).not.toHaveBeenCalled();
	mouse("click", 0, 0);
	expect(close).toHaveBeenCalledTimes(1);
	key("\x1b");
	expect(close).toHaveBeenCalledTimes(2);
});

it("accumulates quick drag events between frames and clamps a pan at both edges", () => {
	const { draw, mouse, key } = setup();
	key("="); key("="); key("=");
	const start = draw();
	mouse("press", 50, 16);
	mouse("drag", 45, 16);
	mouse("drag", 40, 16);
	mouse("release", 40, 16);
	const moved = draw();
	expect(moved.x - start.x).toBeGreaterThan(8 * moved.w / 86);
	for (let i = 0; i < 50; i++) key("\x1b[C");
	expect(draw().x).toBe(1004 - moved.w);
	for (let i = 0; i < 50; i++) key("\x1b[D");
	expect(draw().x).toBe(0);
});

it("fits landscape and portrait images inside the viewport and keeps controls on screen", () => {
	const { panel, screen } = setup();
	const cell = getCellDimensions();
	for (const [widthPx, heightPx] of [[1, 1], [200, 3000], [1200, 300], [1004, 436]]) {
		for (const zoom of [1, 1.25, 2, 4]) {
			const { x, y, columns, rows, crop } = viewport({ widthPx, heightPx }, 62, 20, zoom, { x: -1, y: 2 });
			expect(x).toBeGreaterThanOrEqual(1);
			expect(y).toBeGreaterThanOrEqual(1);
			expect(x + columns).toBeLessThan(62);
			expect(y + rows).toBeLessThan(20);
			expect(crop.x).toBe(0);
			expect(crop.y + crop.height).toBe(heightPx);
			if (zoom === 1) {
				expect([crop.width, crop.height]).toEqual([widthPx, heightPx]);
				expect(Math.abs(columns * cell.widthPx / widthPx - rows * cell.heightPx / heightPx))
					.toBeLessThanOrEqual(cell.widthPx / widthPx + cell.heightPx / heightPx);
			}
		}
	}
	for (const width of [1, 3, 9, 14, 25, 46, 72, 100]) {
		for (const row of panel.render(width)) {
			if (!row.includes("\x1b_G")) expect(visibleWidth(row)).toBeLessThanOrEqual(width);
		}
	}
	Object.assign(screen.terminal, { rows: 3 });
	expect(panel.render(20)).toHaveLength(3);
	expect(panel.render(20).join("")).not.toContain("\x1b_G");
	expect(viewer(screen, "ordinary text", "", vi.fn())).toBeUndefined();
	expect(viewer(screen, "\x1b_Ga=T;invalid", "", vi.fn())).toBeUndefined();
});
