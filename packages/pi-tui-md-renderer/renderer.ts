// Pi's public transformer supplies the owner. Decorate just that Markdown instance
// for one synchronous render, restoring the host theme and token method in finally.
import { randomUUID } from "node:crypto";
import {
	Markdown, Marked, stripTerminalSequences, visibleWidth, wrapTextWithAnsi,
	type Component, type MarkdownTheme, type Token, type Tokens, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { localImage } from "./image.ts";
import { copyLabel, minimal as defaultStyle, readingWidth } from "./presets/minimal.ts";

export interface Owner {
	root: string;
	light(): boolean;
	fullscreen(): boolean;
	images(): number;
	copy(text: string): void;
}

type Leaf = Component & {
	theme: MarkdownTheme;
	renderToken(token: Token, width: number, next?: string, context?: unknown): string[];
};
type Frame = { leaf: Leaf; view?: View };
type Hit = { x: number; text: string };
type View = {
	owner: Owner;
	source: string;
	stream: boolean;
	buttons: boolean;
	light: boolean;
	marker: string;
	blocks: string[];
	hits: Map<number, Hit>;
	input?: readonly string[];
	output?: readonly string[];
	pressed?: Hit;
};
type Hook = { current?: Frame; owners: Set<Owner>; views: WeakMap<Leaf, View>; restore(): void };

// One hook per host prototype, including reloads. Messages and actions belong to individual sessions.
const key = Symbol.for("pi-tui-md-renderer.v1");
const prototype = Markdown.prototype as unknown as Leaf & { [key]?: Hook };
const end = "\x1b\\";

export function install(owner: Owner) {
	if (typeof prototype.renderToken !== "function" || typeof prototype.render !== "function") return;
	const hook = prototype[key] ??= attach();
	hook.owners.add(owner);
	const leaves = new Set<WeakRef<Leaf>>();
	return {
		activate(source: string, stream: boolean) {
			const frame = hook.current;
			if (!frame || frame.view || !hook.owners.has(owner)) return;
			const { leaf } = frame;
			const buttons = !stream && owner.fullscreen();
			const light = owner.light();
			let view = hook.views.get(leaf);
			if (!view || view.owner !== owner || view.buttons !== buttons || view.light !== light ||
				view.stream !== stream || (!stream && view.source !== source)) {
				if (view?.owner !== owner) leaves.add(new WeakRef(leaf));
				// A completed message can reuse the same cached blocks as its stream.
				leaf.invalidate();
				view = {
					owner, source, stream, light, buttons, marker: "\x1b_pi-md-" + randomUUID() + ":",
					blocks: [], hits: new Map(),
				};
				hook.views.set(leaf, view);
			}
			frame.view = view;
			decorate(leaf, view);
		},
		dispose() {
			if (!hook.owners.delete(owner)) return;
			for (const ref of leaves) {
				const leaf = ref.deref();
				if (!leaf || hook.views.get(leaf)?.owner !== owner) continue;
				hook.views.delete(leaf);
				leaf.invalidate();
			}
			leaves.clear();
			if (hook.owners.size === 0) hook.restore();
		},
	};
}

function attach(): Hook {
	const render = prototype.render;
	const mouse = prototype.handleMouse;
	const hook: Hook = {
		owners: new Set(),
		views: new WeakMap(),
		restore() {
			// Never tear down a later extension's wrapper.
			if (prototype.render !== wrappedRender || prototype.handleMouse !== wrappedMouse) return;
			prototype.render = render;
			if (mouse) prototype.handleMouse = mouse;
			else delete prototype.handleMouse;
			delete prototype[key];
		},
	};

	function wrappedRender(this: Leaf, width: number) {
		if (!hook.owners.size) return render.call(this, width);
		const previous = hook.current;
		const frame: Frame = { leaf: this };
		const theme = this.theme;
		const override = Object.hasOwn(this, "renderToken") ? this.renderToken : undefined;
		hook.current = frame;
		try {
			const lines = render.call(this, width);
			const view = frame.view ?? hook.views.get(this);
			return view?.blocks.length ? bind(view, lines) : lines;
		} finally {
			hook.current = previous;
			if (frame.view) {
				this.theme = theme;
				if (override) this.renderToken = override;
				else Reflect.deleteProperty(this, "renderToken");
			}
		}
	}

	function wrappedMouse(this: Leaf, event: TuiMouseEvent) {
		const view = hook.views.get(this);
		if (view?.buttons && hook.owners.has(view.owner) && view.owner.fullscreen()) {
			const hit = view.hits.get(event.y);
			if (event.type === "press" || event.type === "drag") view.pressed = undefined;
			if (hit && event.button === "left" && !event.shift && !event.alt && !event.ctrl &&
				event.x >= hit.x && event.x < hit.x + visibleWidth(copyLabel)) {
				if (event.type === "press") view.pressed = hit;
				else if (event.type === "click") {
					if (view.pressed === hit && (event.clickCount ?? 1) === 1) view.owner.copy(hit.text);
					view.pressed = undefined;
				} else return;
				return { handled: true, render: false };
			}
		}
		return mouse?.call(this, event);
	}
	prototype.render = wrappedRender;
	prototype.handleMouse = wrappedMouse;
	return hook;
}

function decorate(leaf: Leaf, view: View) {
	const original = leaf.renderToken;
	const style = defaultStyle(leaf.theme, view.light);
	leaf.theme = style.theme;
	let images = 0;
	let parent: "list" | "blockquote" | undefined;
	leaf.renderToken = function (token, width, next, context) {
		// Pi owns list prefixes and quote borders. Reuse this style for fences in list items.
		if (context || (parent && !(parent === "list" && token.type === "code"))) {
			return original.call(leaf, token, width, next, context);
		}
		if (token.type === "list" || token.type === "blockquote") {
			parent = token.type;
			if (parent === "blockquote") leaf.theme = { ...style.theme, italic: text => text };
			try {
				return original.call(leaf, token, Math.min(width, readingWidth), next);
			} finally {
				leaf.theme = style.theme;
				parent = undefined;
			}
		}
		if (token.type === "heading") {
			leaf.theme = { ...style.theme, heading: style.heading(token.depth), bold: text => text };
			// Ask Pi to render inline Markdown without its H1 underline or H3+ hash prefix.
			try { return original.call(leaf, { ...token, depth: 2 }, width, next); }
			finally { leaf.theme = style.theme; }
		}
		if (token.type === "code" && width >= 16 && isFence(token.raw)) {
			const native = original.call(leaf, token, width);
			// Preserve the host output if another renderer already replaced the fences.
			if (native.length < 2 || !stripTerminalSequences(native[0]).startsWith("```") ||
				stripTerminalSequences(native.at(-1)!) !== "```") {
				return original.call(leaf, token, width, next);
			}
			const indent = leaf.theme.codeBlockIndent ?? "  ";
			const body = native.slice(1, -1).map(row => row.startsWith(indent) ? row.slice(indent.length) : row);
			const closed = closedFence(token.raw);
			const anchor = view.buttons && closed && token.text ? buttonAnchor(view, token.text) : "";
			const lines = style.code(stripTerminalSequences(token.lang ?? ""), body, width, anchor);
			if (next && next !== "space") lines.push("");
			return lines;
		}
		if (token.type === "paragraph" && !view.stream && token.tokens?.length === 1 &&
			token.tokens[0].type === "image") {
			const image = token.tokens[0] as Tokens.Image;
			const max = images++ < 4 ? view.owner.images() : 0;
			const rows = max ? localImage(view.owner.root, image.href, width, max) : undefined;
			const lines = rows ? [...rows] : [];
			// Empty alt text should not make an unavailable image disappear.
			const label = image.text || (!rows && !/^data:/i.test(image.href) ? image.href : "");
			if (label) lines.push(style.muted(stripTerminalSequences(label)));
			if (!lines.length) lines.push(style.muted("Image"));
			if (next && next !== "space") lines.push("");
			return lines;
		}
		const rows = original.call(leaf, token, width, next, context);
		if (token.type === "paragraph" && width > readingWidth) {
			return rows.flatMap(row => wrapTextWithAnsi(row, readingWidth));
		}
		return rows;
	};
}

// Each view carries its own marker across wrapper lifetimes and repeated resizes.
function buttonAnchor(view: View, text: string) {
	let index = view.blocks.indexOf(text);
	if (index < 0) index = view.blocks.push(text) - 1;
	return view.marker + index + end;
}

function isFence(raw: string) {
	return /^ {0,3}(`{3,}|~{3,})/.test(raw);
}

export function closedFence(raw: string) {
	const fence = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
	const last = /\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/.exec(raw)?.[1];
	return !!fence && !!last && last.startsWith(fence);
}

// Resolve button columns after Pi wraps and pads lines. The private markers
// stay in Pi's block cache, never in terminal output, the clipboard or history.
function bind(view: View, lines: readonly string[]) {
	if (view.input === lines && view.output) return view.output;
	view.input = lines;
	view.hits.clear();
	view.pressed = undefined;
	const tabs = sourceBlocks(view);
	let index = 0;
	view.output = lines.map((line, y) => {
		const start = line.indexOf(view.marker);
		if (start < 0) return line;
		const next = line.indexOf(end, start);
		const code = view.blocks[Number(line.slice(start + view.marker.length, next))];
		const raw = tabs[index++];
		const text = raw?.replaceAll("\t", "   ") === code ? raw : code;
		const before = line.slice(0, start);
		if (text) view.hits.set(y, { x: visibleWidth(before), text });
		return before + line.slice(next + end.length);
	});
	return view.output;
}

// Pi expands tabs to three spaces before lexing. Marked also expands them in
// lists, so protect the original tabs in a second, copy-only pass when needed.
function sourceBlocks({ source, marker }: View) {
	const blocks: string[] = [];
	if (!source.includes("\t")) return blocks;
	function visit(tokens: Token[]) {
		for (const token of tokens) {
			if (token.type === "list") {
				for (const item of (token as Tokens.List).items) visit(item.tokens);
			}
			if (token.type === "code" && token.text && closedFence(token.raw)) {
				blocks.push(token.text.replaceAll(marker, "\t"));
			}
		}
	}
	visit(new Marked().lexer(source.replaceAll("\t", marker)));
	return blocks;
}
