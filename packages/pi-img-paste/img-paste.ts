/**
 * pi-img-paste — rides pi's native Ctrl+V image paste; no third-party chip UI.
 *
 * pi writes pasted clipboard images to /tmp/pi-clipboard-<uuid>.<ext> and
 * inserts the path into the editor (wl-paste / xclip / native clipboard).
 * That path protocol is exactly right for text-only models: the path reaches
 * them as text.
 *
 * For vision models, attach the image and keep the path in the text.
 * The editor shows [figN] on paste and the input hook resolves it to a path.
 * The user transcript uses the same label with a native file link.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CustomEditor, UserMessageComponent, resizeImage, type ExtensionAPI, type ResizedImage } from "@earendil-works/pi-coding-agent";
import {
	Container, Image, Text, getCapabilities, getCellDimensions, getImageDimensions, getOsc8LinkAtColumn, hyperlink,
	matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth, type Component, type EditorComponent,
	type OverlayHandle, type TUI, type TuiAltScreen, type TuiMouseEvent,
} from "@earendil-works/pi-tui";

interface ImageContent {
	type: "image";
	data: string; // base64
	mimeType: string;
}

const FIGURE_ENTRY = "pi-img-paste-figure";
/** Entries written by earlier releases (pi-look) stay readable. */
const FIGURE_ENTRIES: readonly string[] = [FIGURE_ENTRY, "pi-look-figure"];
const FIGURE_LABEL = /\[fig([1-9]\d*)\]/g;

const MIME_BY_EXT: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	bmp: "image/bmp",
};

function pasteReferences(tmp: string): RegExp {
	const prefix = join(tmp, "pi-").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	// Keep an inner /tmp/... or a prefix of a longer filename from matching.
	const path = `(?<![\\w/\\\\])${prefix}clipboard-[0-9a-f-]{36}\\.(?:png|jpe?g|webp|gif|bmp)(?![\\w/\\\\]|\\.\\w)`;
	return new RegExp(`\\[image: (${path})\\]|(${path})`, "g");
}

function findPastePaths(text: string, references: RegExp): Set<string> {
	return new Set(Array.from(text.matchAll(references), ([, wrapped, bare]) => wrapped ?? bare));
}

function isCommandDraft(text: string): boolean {
	const start = text.trimStart();
	return start.startsWith("!") || /^\/[\w:-]+(?:\s|$)/.test(start);
}

/** Match against the rendered line so ANSI styling and wide characters count correctly. */
export function figureLabelAtColumn(line: string, column: number): { number: number; column: number } | undefined {
	const text = stripTerminalSequences(line);
	for (const match of text.matchAll(FIGURE_LABEL)) {
		const start = visibleWidth(text.slice(0, match.index));
		if (column >= start && column < start + match[0].length) {
			return { number: Number(match[1]), column: start };
		}
	}
}

/** Figure numbers referenced by the draft, in reading order and bounded by known paths. */
export function draftFigureNumbers(text: string, count: number): number[] {
	const numbers: number[] = [];
	const seen = new Set<number>();
	for (const match of text.matchAll(FIGURE_LABEL)) {
		const number = Number(match[1]);
		if (number <= count && !seen.has(number)) {
			seen.add(number);
			numbers.push(number);
		}
	}
	return numbers;
}

async function readFigure(path: string, options: Parameters<typeof resizeImage>[2]): Promise<ResizedImage | null> {
	const mime = MIME_BY_EXT[path.split(".").pop() ?? ""];
	const stat = await fs.promises.stat(path);
	// Bound encoded input and decoded pixels before starting Pi's resize worker.
	if (!mime || !stat.isFile() || stat.size > 12 * 1024 * 1024) return null;
	const bytes = await fs.promises.readFile(path);
	if (bytes.length > 12 * 1024 * 1024) return null;
	const size = getImageDimensions(bytes.toString("base64"), mime);
	if (!size || size.widthPx * size.heightPx > 16_000_000) return null;
	return resizeImage(bytes, mime, options);
}

function figureLink(number: number, path: string): string {
	const label = `[fig${number}]`;
	if (!getCapabilities().hyperlinks) return label;
	// BEL survives Markdown's backslash handling, including paths in code spans.
	return hyperlink(`\x1b[4m${label}\x1b[24m`, pathToFileURL(path).href).replaceAll("\x1b\\", "\x07");
}

type CaptureMessageFigures = (render: () => readonly string[], capture: (numbers: number[]) => void) => readonly string[];

const CHIP_INDENT = 2;
const CHIP_GAP = 3;
const CHIP_IMAGE_GAP = 2;
const CHIP_IMAGE_COLUMNS = 6;
const DRAFT_FIGURES_WIDGET = "pi-img-paste:draft-figures";
const DRAFT_GAP = 1;
const DRAFT_BORDER_WIDTH = 2;

interface DraftFigurePreview {
	hoverThumbnail(number: number, path: string, row: number, column: number): void;
	openThumbnail(number: number, path: string): void;
	dismiss(): void;
	hasOverlay(): boolean;
}

interface DraftHit {
	number: number;
	path: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

function draftThumbnails(
	readDraft: () => string, tui: TUI, paths: readonly (string | undefined)[], showImages: () => boolean,
	preview?: DraftFigurePreview,
): Component & { dispose(): void } {
	let active = true;
	let wanted: number[] = [];
	let hits: DraftHit[] = [];
	const thumbnails = new Map<string, ResizedImage | null>();
	const images = new Map<string, { data: ResizedImage; component: Image }>();
	const queued = new Set<string>();
	let loading = Promise.resolve();
	const supported = () => tui.mode === "fullscreen" && getCapabilities().images === "kitty" && showImages();
	const queue = (path: string) => {
		if (queued.has(path) || thumbnails.has(path)) return;
		queued.add(path);
		loading = loading.then(async () => {
			try {
				if (!active || thumbnails.has(path) || !wanted.some((number) => paths[number - 1] === path)) return;
				if (thumbnails.size >= 64) {
					const evict = [...thumbnails.keys()].find((cachedPath) => !wanted.some((number) => paths[number - 1] === cachedPath));
					if (evict === undefined) {
						thumbnails.set(path, null);
						return;
					}
					thumbnails.delete(evict);
					images.delete(evict);
				}
				const image = await readFigure(path, { maxWidth: 128, maxHeight: 96, maxBytes: 32 * 1024 })
					.catch(() => null);
				if (!active) return;
				thumbnails.set(path, image);
				if (wanted.some((number) => paths[number - 1] === path)) tui.requestRender();
			} finally {
				queued.delete(path);
			}
		}).catch(() => {});
	};
	return {
		invalidate() {
			for (const { component } of images.values()) component.invalidate();
		},
		dispose() {
			active = false;
			hits = [];
			queued.clear();
			thumbnails.clear();
			images.clear();
		},
		handleMouse(event) {
			if (!active) return undefined;
			const hit = hits.find((item) => event.x >= item.x && event.x < item.x + item.width &&
				event.y >= item.y && event.y < item.y + item.height);
			if (event.type === "move") {
				if (!hit) {
					preview?.dismiss();
					return undefined;
				}
				const originX = event.screenX - event.x;
				const originY = event.screenY - event.y;
				preview?.hoverThumbnail(hit.number, hit.path, originY + hit.y, originX + hit.x);
				return { handled: true, render: false };
			}
			if (event.type === "press") {
				if (!hit || event.button !== "left" || event.shift || event.alt || event.ctrl) return undefined;
				preview?.dismiss();
				return { handled: true, render: false };
			}
			if (event.type === "click" && hit && event.button === "left" && !event.shift && !event.alt && !event.ctrl) {
				preview?.openThumbnail(hit.number, hit.path);
				return { handled: true };
			}
			return undefined;
		},
		render(width) {
			if (!active || !supported()) {
				hits = [];
				return [];
			}
			wanted = draftFigureNumbers(readDraft(), paths.length);
			if (!wanted.length) {
				hits = [];
				return [];
			}
			const maxImageColumns = Math.min(CHIP_IMAGE_COLUMNS, width - CHIP_INDENT - DRAFT_BORDER_WIDTH);
			if (maxImageColumns < 1) {
				hits = [];
				return [];
			}
			const entries: { number: number; path: string; line: string; columns: number }[] = [];
			for (const number of wanted) {
				const path = paths[number - 1];
				if (!path) continue;
				if (!thumbnails.has(path)) {
					queue(path);
					continue;
				}
				const data = thumbnails.get(path);
				if (!data) continue;
				let image = images.get(path);
				if (image?.data !== data) {
					image = { data, component: new Image(data.data, data.mimeType, { fallbackColor: (text) => text }, {
						maxWidthCells: CHIP_IMAGE_COLUMNS, maxHeightCells: 1,
					}) };
					images.set(path, image);
				}
				const line = image.component.render(maxImageColumns + 2)[0];
				// Same one-row placement trick as message chips: text first, images after.
				if (!line.startsWith("\x1b_G")) continue;
				const controls = /\x1b_G([^;]*);/.exec(line)?.[1] ?? "";
				const columns = Math.max(1, Math.min(maxImageColumns,
					Number(/(?:^|,)c=(\d+)(?:,|$)/.exec(controls)?.[1] ?? maxImageColumns)));
				entries.push({ number, path, line, columns });
			}
			if (!entries.length) {
				hits = [];
				return [];
			}
			const lines: string[] = [];
			hits = [];
			let band: { number: number; path: string; columns: number; start: number }[] = [];
			let top = "";
			let middle = "";
			let bottom = "";
			let placements = "";
			let column = CHIP_INDENT;
			const resetBand = () => {
				top = " ".repeat(CHIP_INDENT);
				middle = " ".repeat(CHIP_INDENT);
				bottom = " ".repeat(CHIP_INDENT);
				placements = "";
				column = CHIP_INDENT;
				band = [];
			};
			const flush = () => {
				if (!band.length) return;
				const y = lines.length;
				lines.push(top, middle + placements, bottom);
				for (const item of band) {
					hits.push({ number: item.number, path: item.path, x: item.start, y,
						width: item.columns + DRAFT_BORDER_WIDTH, height: 3 });
				}
				band = [];
			};
			resetBand();
			for (const entry of entries) {
				const boxWidth = entry.columns + DRAFT_BORDER_WIDTH;
				if (band.length > 0 && column + DRAFT_GAP + boxWidth > width) {
					flush();
					resetBand();
				}
				if (band.length > 0) {
					top += " ".repeat(DRAFT_GAP);
					middle += " ".repeat(DRAFT_GAP);
					bottom += " ".repeat(DRAFT_GAP);
					column += DRAFT_GAP;
				}
				const start = column;
				const inner = "─".repeat(entry.columns);
				top += `┌${inner}┐`;
				middle += `│${" ".repeat(entry.columns)}│`;
				bottom += `└${inner}┘`;
				placements += `\x1b[${start + 2}G${entry.line}`;
				band.push({ number: entry.number, path: entry.path, columns: entry.columns, start });
				column += boxWidth;
			}
			flush();
			return lines;
		},
	};
}

function attachTranscriptChips(
	tui: TUI, paths: readonly (string | undefined)[], showImages: () => boolean, isCovered: () => boolean,
	captureFigures: CaptureMessageFigures,
): (() => void) | undefined {
	const document = tui?.children?.[0];
	// Pi mounts the chat container after its header and resource list.
	const chat = document instanceof Container ? document.children.at(-1) : undefined;
	if (!(chat instanceof Container)) return;
	const screen = tui as Partial<TuiAltScreen>;
	const supportsImages = () => tui.mode === "fullscreen" && getCapabilities().images === "kitty" &&
		typeof screen.getScreenLines === "function" && showImages();
	const thumbnails = new Map<number, ResizedImage | null>();
	const decorated = new WeakMap<UserMessageComponent, () => void>();
	let active = true;
	let busy = false;
	const schedule = () => {
		if (!active || busy || !supportsImages() || isCovered()) return;
		busy = true;
		// The fullscreen renderer lays out all messages. Read only chips visible in the finished frame.
		queueMicrotask(async () => {
			try {
				if (!active || !supportsImages() || isCovered()) return;
				const visible = new Set<number>();
				for (const line of screen.getScreenLines?.() ?? []) {
					if (!line.includes("▧")) continue;
					const caption = line.split("\x1b_G", 1)[0];
					const text = stripTerminalSequences(caption).trimStart();
					if (!text.startsWith("▧ ")) continue;
					for (const match of text.matchAll(/▧ \[fig([1-9]\d*)\]/g)) visible.add(Number(match[1]));
				}
				const number = [...visible].find((id) => paths[id - 1] && !thumbnails.has(id));
				if (number === undefined) return;
				if (thumbnails.size >= 64) {
					const oldestOffscreen = [...thumbnails.keys()].find((id) => !visible.has(id));
					if (oldestOffscreen === undefined) return;
					thumbnails.delete(oldestOffscreen);
				}
				const path = paths[number - 1];
				if (!path) return;
				const image = await readFigure(path, { maxWidth: 128, maxHeight: 96, maxBytes: 32 * 1024 })
					.catch(() => null);
				if (active) {
					thumbnails.set(number, image);
					tui.requestRender();
				}
			} finally {
				busy = false;
			}
		});
	};
	const decorate = (message: Component) => {
		if (!(message instanceof UserMessageComponent) || decorated.has(message)) return;
		let numbers: number[] = [];
		const images = new Map<number, { data: ResizedImage; component: Image }>();
		const footer: Component = {
			invalidate() {
				for (const { component } of images.values()) component.invalidate();
			},
			render(width) {
				if (!numbers.length) return [];
				const reserveImages = supportsImages();
				const drawImages = reserveImages && !isCovered();
				if (drawImages) schedule();
				const indent = " ".repeat(CHIP_INDENT);
				const gap = " ".repeat(CHIP_GAP);
				const lines: string[] = [];
				let text = indent;
				let column = CHIP_INDENT;
				let placements = "";
				const flush = () => {
					lines.push(truncateToWidth(text.trimEnd(), width) + placements);
					text = indent;
					column = CHIP_INDENT;
					placements = "";
				};
				for (const number of numbers) {
					const path = paths[number - 1];
					if (!path) continue;
					const label = `▧ ${figureLink(number, path)}`;
					const labelWidth = visibleWidth(label);
					const imageColumns = reserveImages
						? Math.max(0, Math.min(CHIP_IMAGE_COLUMNS, width - CHIP_INDENT - labelWidth - CHIP_IMAGE_GAP)) : 0;
					const chipWidth = labelWidth + (imageColumns ? CHIP_IMAGE_GAP + imageColumns : 0);
					if (column > CHIP_INDENT && column + CHIP_GAP + chipWidth > width) flush();
					if (column > CHIP_INDENT) {
						text += gap;
						column += CHIP_GAP;
					}
					const imageColumn = column + labelWidth + CHIP_IMAGE_GAP;
					text += label + " ".repeat(chipWidth - labelWidth);
					column += chipWidth;
					const data = thumbnails.get(number);
					if (!data) images.delete(number);
					if (!data || !drawImages || !imageColumns) continue;
					let image = images.get(number);
					if (image?.data !== data) {
						image = { data, component: new Image(data.data, data.mimeType, { fallbackColor: (text) => text }, {
							maxWidthCells: CHIP_IMAGE_COLUMNS, maxHeightCells: 1,
						}) };
						images.set(number, image);
					}
					const line = image.component.render(imageColumns + 2)[0];
					// Paint text first so later captions cannot erase image cells.
					// Pi caches the first placement; later native uploads reuse their own IDs.
					if (line.startsWith("\x1b_G")) placements += `\x1b[${imageColumn + 1}G${line}`;
				}
				flush();
				return lines;
			},
		};
		const render = message.render;
		const withFooter = (width: number) => {
			if (!message.children.includes(footer)) message.addChild(footer);
			return captureFigures(() => render.call(message, width), (next) => { numbers = next; });
		};
		message.render = withFooter;
		message.invalidate();
		decorated.set(message, () => {
			if (message.render === withFooter) message.render = render;
			message.removeChild(footer);
		});
	};
	const originalAdd = chat.addChild;
	const add = (component: Component) => {
		decorate(component);
		originalAdd.call(chat, component);
	};
	chat.addChild = add;
	for (const child of chat.children) decorate(child);
	return () => {
		active = false;
		if (chat.addChild === add) chat.addChild = originalAdd;
		for (const child of chat.children) {
			if (child instanceof UserMessageComponent) decorated.get(child)?.();
		}
		thumbnails.clear();
	};
}

const ZOOM_LEVELS = [1, 1.25, 1.5, 2, 2.5, 3, 4];

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

export function figureViewport(
	image: Pick<ResizedImage, "width" | "height">, width: number, height: number, zoom: number, center: { x: number; y: number },
) {
	const cell = getCellDimensions();
	const scale = zoom * Math.min(width * cell.widthPx / image.width, height * cell.heightPx / image.height);
	const cropWidth = zoom === 1 ? image.width : clamp(Math.floor(width * cell.widthPx / scale), 1, image.width);
	const cropHeight = zoom === 1 ? image.height : clamp(Math.floor(height * cell.heightPx / scale), 1, image.height);
	return {
		cropX: clamp(Math.round(center.x * image.width - cropWidth / 2), 0, image.width - cropWidth),
		cropY: clamp(Math.round(center.y * image.height - cropHeight / 2), 0, image.height - cropHeight),
		cropWidth,
		cropHeight,
		columns: clamp(Math.round(cropWidth * scale / cell.widthPx), 1, width),
		rows: clamp(Math.round(cropHeight * scale / cell.heightPx), 1, height),
	};
}

function figureViewer(tui: TUI, number: number, close: () => void) {
	let image: ResizedImage | null | undefined;
	let component: Image | undefined;
	let zoomLevel = 0;
	let center = { x: 0.5, y: 0.5 };
	let viewport: ReturnType<typeof figureViewport> | undefined;
	let bounds: { x: number; y: number; width: number; height: number } | undefined;
	let drag: { x: number; y: number } | undefined;
	let placement: { prefix: string; upload: string; line: string } | undefined;
	const zoomTo = (level: number) => {
		if (!image) return;
		const next = clamp(level, 0, ZOOM_LEVELS.length - 1);
		if (next === zoomLevel) return;
		zoomLevel = next;
		if (next === 0) center = { x: 0.5, y: 0.5 };
		tui.requestRender();
	};
	const pan = (dx: number, dy: number) => {
		if (!zoomLevel || !viewport || !image) return;
		const { cropWidth, cropHeight, columns, rows } = viewport;
		const offset = (position: number, delta: number, pixels: number, crop: number, cells: number) => {
			const min = crop / 2;
			const max = pixels - min;
			return clamp(clamp(position * pixels, min, max) + delta * crop / cells, min, max) / pixels;
		};
		center = {
			x: offset(center.x, dx, image.width, cropWidth, columns),
			y: offset(center.y, dy, image.height, cropHeight, rows),
		};
		tui.requestRender();
	};
	const panel: Component = {
		invalidate: () => component?.invalidate(),
		handleInput(data) {
			if (matchesKey(data, "escape")) close();
			else if (matchesKey(data, "+") || matchesKey(data, "=")) zoomTo(zoomLevel + 1);
			else if (matchesKey(data, "-")) zoomTo(zoomLevel - 1);
			else if (matchesKey(data, "0")) zoomTo(0);
			else if (matchesKey(data, "left")) pan(-4, 0);
			else if (matchesKey(data, "right")) pan(4, 0);
			else if (matchesKey(data, "up")) pan(0, -2);
			else if (matchesKey(data, "down")) pan(0, 2);
		},
		handleMouse(event) {
			const inside = bounds && event.x >= bounds.x && event.y >= bounds.y &&
				event.x < bounds.x + bounds.width && event.y < bounds.y + bounds.height;
			if (event.type === "wheel" && event.wheelDelta) zoomTo(zoomLevel + (event.wheelDelta < 0 ? 1 : -1));
			else if (event.type === "press" && event.button === "left" && inside) drag = { x: event.x, y: event.y };
			else if (event.type === "drag" && drag) {
				pan(drag.x - event.x, drag.y - event.y);
				drag = { x: event.x, y: event.y };
			} else if (event.type === "release") drag = undefined;
			else if (event.type === "click" && event.button === "left" && !inside) close();
			return { handled: true, render: false };
		},
		render(width) {
			const rows = Math.max(1, tui.terminal.rows);
			const lines = Array<string>(rows).fill("");
			const size = image ? ` · ${image.originalWidth}×${image.originalHeight}` : "";
			lines[0] = truncateToWidth(`Image [fig${number}]${size} · ${ZOOM_LEVELS[zoomLevel] * 100}% · Esc to close`, width);
			bounds = undefined;
			viewport = undefined;
			if (rows < 4) return lines;
			if (!image) {
				lines[Math.floor(rows / 2)] = truncateToWidth(image === null ? "Image unavailable" : "Loading image…", width);
				return lines;
			}
			component ??= new Image(image.data, image.mimeType, { fallbackColor: (text) => text });
			const nativeImage = component.render(40)[0];
			const header = /^\x1b_G([^;]*);/.exec(nativeImage);
			if (!header) {
				lines[Math.floor(rows / 2)] = truncateToWidth(nativeImage, width);
				return lines;
			}
			viewport = figureViewport(image, Math.max(1, width - 2), rows - 3, ZOOM_LEVELS[zoomLevel], center);
			const { cropX, cropY, cropWidth, cropHeight, columns, rows: imageRows } = viewport;
			const x = Math.floor((width - columns) / 2);
			const y = Math.floor((rows - imageRows) / 2);
			// Keep the native Image upload and ID. Pi's compositor can reuse it for each cropped placement.
			const controls = header[1].replace(/,[cr]=\d+/g, "");
			const prefix = " ".repeat(x) +
				`\x1b_G${controls},c=${columns},r=${imageRows},x=${cropX},y=${cropY},w=${cropWidth},h=${cropHeight};`;
			if (placement?.prefix !== prefix || placement.upload !== nativeImage) {
				placement = { prefix, upload: nativeImage, line: prefix + nativeImage.slice(header[0].length) };
			}
			lines[y] = placement.line;
			lines[rows - 1] = truncateToWidth("Wheel / +/- Zoom   0 Fit   Drag / arrows Pan", width);
			bounds = { x, y, width: columns, height: imageRows };
			return lines;
		},
	};
	return { panel, setImage: (result: ResizedImage | null) => { image = result; } };
}

function attachFigurePreview(
	editor: EditorComponent, tui: TUI, paths: readonly (string | undefined)[], showImages: () => boolean,
) {
	// getScreenLines is a public API of Pi's fullscreen renderer.
	const screen = tui as Partial<TuiAltScreen>;
	if (!screen) return;
	const supported = () => tui.mode === "fullscreen" && getCapabilities().images === "kitty" &&
		typeof screen.getScreenLines === "function";
	const figureAt = (column: number, row: number, transcript: boolean) => {
		const line = screen.getScreenLines?.()[row] ?? "";
		const hit = figureLabelAtColumn(line, column);
		const path = hit && paths[hit.number - 1];
		if (!hit || !path) return;
		if (transcript && getOsc8LinkAtColumn(line, column) !== pathToFileURL(path).href) return;
		return { ...hit, row, path, transcript, thumbnail: false };
	};
	type PreviewTarget = NonNullable<ReturnType<typeof figureAt>>;
	let hovered: PreviewTarget | undefined;
	let openTimer: ReturnType<typeof setTimeout> | undefined;
	let idleTimer: ReturnType<typeof setTimeout> | undefined;
	let overlay: OverlayHandle | undefined;
	let viewer: OverlayHandle | undefined;
	let pressedFigure: (NonNullable<typeof hovered> & { x: number }) | undefined;
	let cached: { path: string; image: ResizedImage } | undefined;
	let loading = Promise.resolve();

	const dismiss = () => {
		hovered = undefined;
		clearTimeout(openTimer);
		clearTimeout(idleTimer);
		overlay?.hide();
		overlay = undefined;
	};
	const show = async (target: PreviewTarget) => {
		const stillHere = () => hovered === target && supported() && showImages() && !tui.hasOverlay() &&
			(target.thumbnail || figureAt(target.column, target.row, target.transcript)?.path === target.path);
		if (!stillHere()) return;
		const image = cached?.path === target.path ? cached.image : await readFigure(target.path, {
			maxWidth: 384, maxHeight: 240, maxBytes: 256 * 1024,
		});
		if (!image || !stillHere()) return;
		cached = { path: target.path, image };

		const { columns, rows } = tui.terminal;
		const width = Math.min(40, columns);
		const bandHeight = target.thumbnail ? 3 : 1;
		const above = target.row;
		const below = rows - target.row - bandHeight;
		const available = Math.max(above, below);
		if (width < 12 || available < 3) return;
		const panel = new Container();
		panel.addChild(new Text(`[fig${target.number}] · ${image.originalWidth}×${image.originalHeight}`, 0, 0));
		panel.addChild(new Image(image.data, image.mimeType, { fallbackColor: (text) => text }, {
			maxHeightCells: Math.min(10, available - 1),
		}));
		const height = panel.render(width).length;
		overlay = tui.showOverlay(panel, {
			width,
			row: above >= below ? above - height : target.row + bandHeight,
			col: Math.min(target.column, columns - width),
			nonCapturing: true,
			visible: (w, h) => w === columns && h === rows,
		});
	};
	const closeViewer = () => {
		viewer?.hide();
		viewer = undefined;
	};
	const openViewer = (target: PreviewTarget) => {
		const { panel, setImage } = figureViewer(tui, target.number, closeViewer);
		const handle = tui.showOverlay(panel, { width: "100%" });
		viewer = handle;
		loading = loading.then(async () => {
			if (viewer !== handle) return;
			const image = await readFigure(target.path, {
				maxWidth: 1920, maxHeight: 1440, maxBytes: 2 * 1024 * 1024,
			}).catch(() => null);
			if (viewer !== handle) return;
			setImage(image);
			tui.requestRender();
		});
	};
	const activate = (target: PreviewTarget) => {
		if (hovered?.path !== target.path || hovered.row !== target.row ||
			hovered.column !== target.column || hovered.transcript !== target.transcript ||
			Boolean(hovered.thumbnail) !== Boolean(target.thumbnail)) {
			dismiss();
			hovered = target;
			openTimer = setTimeout(() => {
				// Serialize resizes. Stale requests bail out before reading or displaying.
				loading = loading.then(() => show(target)).catch(() => {});
			}, 250);
		}
		clearTimeout(idleTimer);
		// Pi dispatches moves inside the owning component only. Expire on idle.
		idleTimer = setTimeout(dismiss, 3_000);
	};
	const hoverThumbnail = (number: number, path: string, row: number, column: number) => {
		if (!supported() || !path) return;
		activate({ number, column, row, path, transcript: false, thumbnail: true });
	};
	const openThumbnail = (number: number, path: string) => {
		if (!supported() || !showImages() || !path) return;
		dismiss();
		openViewer({ number, column: 0, row: 0, path, transcript: false, thumbnail: true });
	};
	const observe = (event: TuiMouseEvent, transcript: boolean) => {
		const target = event.type === "move" && supported()
			? figureAt(event.screenX, event.screenY, transcript) : undefined;
		if (!target) {
			dismiss();
			return;
		}
		activate(target);
	};

	// Pi mounts its transcript document as the first top-level component.
	// Keep Pi's selection and scrolling. Intercept only the release of a figure click.
	const document = tui.children?.[0];
	let detachTranscript: (() => void) | undefined;
	if (document instanceof Container) {
		const documentMouse = document.handleMouse;
		const transcriptMouse: typeof documentMouse = (event) => {
			observe(event, true);
			const pressed = pressedFigure;
			pressedFigure = undefined;
			const { screenX, screenY } = event;
			if ((event.type === "press" || (event.type === "release" && pressed)) &&
				!event.shift && !event.alt && !event.ctrl && supported() && showImages() && !tui.hasOverlay() &&
				typeof screen.resetTextSelection === "function") {
				if (event.type === "press" && event.button === "left") {
					const figure = figureAt(screenX, screenY, true);
					if (figure) pressedFigure = { ...figure, x: screenX };
				} else if (event.type === "release" && pressed?.x === screenX && pressed.row === screenY &&
					(event.button === "left" || event.button === "none") &&
					figureAt(screenX, screenY, true)?.path === pressed.path) {
					screen.resetTextSelection();
					openViewer(pressed);
					return {
						handled: true,
						target: { component: document, originX: screenX - event.x, originY: screenY - event.y,
							width: event.width, height: event.height },
					};
				}
			}
			return documentMouse.call(document, event);
		};
		document.handleMouse = transcriptMouse;
		detachTranscript = () => {
			if (document.handleMouse === transcriptMouse) document.handleMouse = documentMouse;
		};
	}
	const editorMouse = editor.handleMouse;
	const draftMouse = (event: TuiMouseEvent) => {
		pressedFigure = undefined;
		observe(event, false);
		return editorMouse?.call(editor, event);
	};
	editor.handleMouse = draftMouse;
	const editorInput = editor.handleInput;
	const handleInput = (data: string) => {
		dismiss();
		editorInput.call(editor, data);
	};
	editor.handleInput = handleInput;
	return {
		dismiss,
		hoverThumbnail,
		openThumbnail,
		hasOverlay: () => Boolean(overlay || viewer),
		dispose: () => {
			dismiss();
			closeViewer();
			detachTranscript?.();
			if (editor.handleMouse === draftMouse) editor.handleMouse = editorMouse;
			if (editor.handleInput === handleInput) editor.handleInput = editorInput;
		},
	};
}

/**
 * Pure: find pi paste artifacts (pi-clipboard-* in tmpdir) in the
 * text, wrap them as "[image: <path>]" (never double-wrapped), and spec the
 * attachments. read() returning null skips that file — its path stays in the
 * text and the model can still read() it. Returns undefined when nothing
 * attachable was found (no transform). Exported for tests.
 */
export function upgradePastePaths(
	text: string,
	tmp: string,
	read: (p: string) => Buffer | null,
): { text: string; images: { data: string; mimeType: string }[] } | undefined {
	const references = pasteReferences(tmp);
	const attached = new Set<string>();
	const images: { data: string; mimeType: string }[] = [];
	for (const p of findPastePaths(text, references)) {
		const mime = MIME_BY_EXT[p.split(".").pop()?.toLowerCase() ?? ""];
		const buf = mime ? read(p) : null;
		if (!buf || !mime) continue;
		images.push({ data: buf.toString("base64"), mimeType: mime });
		attached.add(p);
	}
	if (!images.length) return undefined;
	text = text.replace(references, (reference, wrapped, bare) =>
		!wrapped && attached.has(bare) ? `[image: ${bare}]` : reference,
	);
	return { text, images };
}

export default function (pi: ExtensionAPI) {
	const tmp = os.tmpdir();
	const references = pasteReferences(tmp);
	const figures = new Map<string, number>();
	const paths: (string | undefined)[] = [];
	const pinned = new Set<string>();
	let disposePreview: (() => void) | undefined;
	let captureMessageFigures: ((numbers: number[]) => void) | undefined;
	const withMessageFigures: CaptureMessageFigures = (render, capture) => {
		const previous = captureMessageFigures;
		captureMessageFigures = capture;
		try {
			return render();
		} finally {
			captureMessageFigures = previous;
		}
	};
	/** Assign the lowest free draft number (sent figures keep their pinned slots). */
	const claimNumber = (path: string): number => {
		const known = figures.get(path);
		if (known !== undefined) return known;
		let free = -1;
		for (let index = 0; index < paths.length; index++) {
			if (paths[index] === undefined) {
				free = index;
				break;
			}
		}
		const number = free === -1 ? paths.length + 1 : free + 1;
		if (free === -1) paths.push(path);
		else paths[free] = path;
		figures.set(path, number);
		return number;
	};
	const remember = (path: string): number => {
		const known = figures.get(path);
		if (known !== undefined) return known;
		const number = paths.push(path);
		figures.set(path, number);
		return number;
	};
	const rememberAt = (path: string, number: number): number => {
		const known = figures.get(path);
		if (known !== undefined) return known;
		if (Number.isInteger(number) && number >= 1 && number <= 10_000) {
			while (paths.length < number) paths.push(undefined);
			const existing = paths[number - 1];
			if (existing !== undefined) {
				if (pinned.has(existing)) return claimNumber(path);
				figures.delete(existing);
			}
			paths[number - 1] = path;
			figures.set(path, number);
			return number;
		}
		return claimNumber(path);
	};
	const save = (path: string): number => {
		const number = claimNumber(path);
		if (!pinned.has(path)) {
			try {
				pi.appendEntry(FIGURE_ENTRY, { path, number });
			} catch {
				// Keep the figure usable for this session even if persistence fails.
			}
			pinned.add(path);
		}
		return number;
	};
	const rememberMessage = (content: string | (ImageContent | { type: "text"; text: string })[], record: (path: string) => void) => {
		const text = typeof content === "string" ? content : content.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
		for (const path of findPastePaths(text, references)) record(path);
	};
	const rememberFigureEntry = (entry: { type: string; customType?: string; data?: unknown }): boolean => {
		if (entry.type !== "custom" || entry.customType === undefined || !FIGURE_ENTRIES.includes(entry.customType)) return false;
		const record = typeof entry.data === "object" && entry.data !== null
			? entry.data as { path?: unknown; number?: unknown; draft?: unknown } : undefined;
		const path = typeof entry.data === "string" ? entry.data : typeof record?.path === "string" ? record.path : undefined;
		if (path === undefined || !findPastePaths(path, references).has(path)) return false;
		if (record && typeof record.number === "number") rememberAt(path, record.number);
		else remember(path);
		if (record?.draft !== true) pinned.add(path);
		return true;
	};
	const shortenDraft = (text: string) => text.replace(references, (reference, wrapped, bare) => {
		const path = wrapped ?? bare;
		const known = figures.get(path);
		const number = claimNumber(path);
		if (known === undefined) {
			try {
				pi.appendEntry(FIGURE_ENTRY, { path, number, draft: true });
			} catch {
				// Draft labels still work for this session if persistence fails.
			}
		}
		return `[fig${number}]`;
	});
	const pruneDraft = (draftText: string) => {
		const keep = new Set<number>();
		for (const match of draftText.matchAll(FIGURE_LABEL)) {
			const number = Number(match[1]);
			if (paths[number - 1] !== undefined) keep.add(number);
		}
		for (const [path, number] of [...figures]) {
			if (pinned.has(path) || keep.has(number)) continue;
			figures.delete(path);
			paths[number - 1] = undefined;
		}
		while (paths.length > 0 && paths[paths.length - 1] === undefined) paths.pop();
	};
	const expandFigures = (text: string, format: (path: string) => string) => text.replace(FIGURE_LABEL, (label, number) => {
		const path = paths[Number(number) - 1];
		return path === undefined ? label : format(path);
	});

	if (typeof pi.registerMarkdownTransformer === "function") {
		pi.on("session_shutdown", () => disposePreview?.());
		pi.on("session_start", (_event, ctx) => {
			disposePreview?.();
			disposePreview = undefined;
			figures.clear();
			paths.length = 0;
			pinned.clear();
			if (ctx.mode !== "tui") return;
			// Replay in session order, including draft aliases and other branches.
			let entries = ctx.sessionManager.getEntries();
			for (const entry of entries) {
				if (!rememberFigureEntry(entry) && entry.type === "message" && entry.message.role === "user") {
					rememberMessage(entry.message.content, (path) => {
						pinned.add(path);
						remember(path);
					});
				}
			}
			let syncedEntries = entries.length;
			const syncFigureEntries = () => {
				entries = ctx.sessionManager.getEntries();
				for (let index = syncedEntries; index < entries.length; index++) rememberFigureEntry(entries[index]);
				syncedEntries = entries.length;
			};
			if (!ctx.ui?.setEditorComponent) return;
			let installTimer: ReturnType<typeof setTimeout> | undefined;
			disposePreview = () => {
				if (installTimer !== undefined) clearTimeout(installTimer);
				installTimer = undefined;
			};
			// Other extensions (for example pi-cc-extensions) replace the editor in
			// their own session_start handlers. Wrap the final editor after them.
			installTimer = setTimeout(() => {
				installTimer = undefined;
				if (!ctx.ui?.setEditorComponent) return;
				const previous = ctx.ui.getEditorComponent?.();
				ctx.ui.setEditorComponent((tui, theme, keybindings) => {
					const editor = previous?.(tui, theme, keybindings) ?? new CustomEditor(tui, theme, keybindings, { embedWorkingStatus: true });
					disposePreview?.();
					const showImages = () => pi.getSettings?.().terminal?.showImages !== false;
					let syncedDraft: string | undefined;
					const readDraft = () => {
						const text = ctx.ui.getEditorText?.() ?? editor.getText();
						if (text !== syncedDraft) {
							syncedDraft = text;
							if (draftFigureNumbers(text, Number.MAX_SAFE_INTEGER).some((number) => paths[number - 1] === undefined)) syncFigureEntries();
						}
						return text;
					};
					const preview = attachFigurePreview(editor, tui, paths, showImages);
					// Pi composites over text rows. Let our overlays cover the entire message while open.
					const detachChips = attachTranscriptChips(tui, paths, showImages, () => Boolean(preview?.hasOverlay()), withMessageFigures);
					disposePreview = () => {
						preview?.dispose();
						detachChips?.();
						if (typeof ctx.ui?.setWidget === "function") ctx.ui.setWidget(DRAFT_FIGURES_WIDGET, undefined);
					};
					const insert = editor.insertTextAtCursor?.bind(editor);
					if (insert) {
						editor.insertTextAtCursor = (text) => {
							preview?.dismiss();
							const image = findPastePaths(text, references).has(text);
							const draftText = readDraft();
							if (image && !isCommandDraft(editor.getText())) {
								pruneDraft(draftText);
								insert(shortenDraft(text));
							} else {
								insert(text);
							}
						};
					}
					if (typeof ctx.ui?.setWidget === "function") {
						ctx.ui.setWidget(DRAFT_FIGURES_WIDGET,
							(widgetTui) => draftThumbnails(readDraft, widgetTui, paths, showImages, preview), { placement: "aboveEditor" });
					}
					const addToHistory = editor.addToHistory?.bind(editor);
					if (addToHistory) {
						editor.addToHistory = (text) => {
							for (const match of text.matchAll(FIGURE_LABEL)) {
								const path = paths[Number(match[1]) - 1];
								if (path !== undefined) save(path);
							}
							addToHistory(text);
						};
					}
					const setText = editor.setText.bind(editor);
					let submitWired = false;
					editor.setText = (text) => {
						preview?.dismiss();
						// Pi installs onSubmit before handing the editor its draft.
						// Commands bypass input hooks, so restore bare paths there.
						const submit = editor.onSubmit?.bind(editor);
						if (!submitWired && submit) {
							editor.onSubmit = (value) => {
								if (isCommandDraft(value)) {
									submit(expandFigures(value, (path) => path));
									return;
								}
								for (const match of value.matchAll(FIGURE_LABEL)) {
									const path = paths[Number(match[1]) - 1];
									if (path !== undefined) save(path);
								}
								submit(value);
							};
							submitWired = true;
						}
						if (isCommandDraft(text)) {
							setText(text);
						} else {
							if (text !== "") pruneDraft(text);
							setText(shortenDraft(text));
						}
					};
					return editor;
				});
			}, 0);
		});
		pi.on("message_start", (event, ctx) => {
			if (ctx.mode === "tui" && event.message.role === "user") {
				rememberMessage(event.message.content, (path) => save(path));
			}
		});
		pi.registerMarkdownTransformer((markdown, { messageType }) => {
			if (messageType !== "user" || !figures.size) return markdown;
			const numbers = captureMessageFigures && new Set<number>();
			const rendered = markdown.replace(references, (reference, wrapped, bare) => {
				const path = wrapped ?? bare;
				const number = figures.get(path);
				if (number === undefined) return reference;
				numbers?.add(number);
				return figureLink(number, path);
			});
			if (numbers) captureMessageFigures?.([...numbers]);
			return rendered;
		});
	}

	pi.on("input", async (event, ctx) => {
		if (event.source === "extension") return;
		const text = event.source === "interactive"
			? expandFigures(event.text, (path) => {
				save(path);
				return `[image: ${path}]`;
			})
			: event.text;
		const expanded = text === event.text ? undefined : { action: "transform" as const, text };
		const m = ctx.model;
		if (!m || !Array.isArray(m.input) || !m.input.includes("image")) return expanded;
		const upgraded = upgradePastePaths(text, tmp, (p) => {
			try {
				return fs.readFileSync(p);
			} catch {
				return null;
			}
		});
		if (!upgraded) return expanded;
		const attached = event.images ?? [];
		const newImages = upgraded.images.filter((image) =>
			!attached.some((other) => other.mimeType === image.mimeType && other.data === image.data),
		);
		const images: ImageContent[] = [...attached, ...newImages.map((i) => ({ type: "image" as const, ...i }))];
		return { action: "transform", text: upgraded.text, images };
	});
}
