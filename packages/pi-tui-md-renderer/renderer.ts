// Pi's public transformer supplies the owner. Decorate just that Markdown instance
// for one synchronous render, restoring the host theme and token method in finally.
import { randomUUID } from "node:crypto";
import {
	Markdown, Marked, stripTerminalSequences, visibleWidth, wrapTextWithAnsi,
	type Component, type MarkdownTheme, type Token, type Tokens, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { localImage } from "./image.ts";
import { copyLabel, minimal as defaultStyle, paintTheme, readingWidth, type AlertKind } from "./presets/minimal.ts";
import { extendMarkdown } from "./syntax.ts";

export interface Owner {
	root: string;
	light(): boolean;
	fullscreen(): boolean;
	images(): number;
	copy(text: string): void;
	preview(upload: string, title: string): void;
}

type Leaf = Component & {
	theme: MarkdownTheme;
	renderToken(token: Token, width: number, next?: string, context?: unknown): string[];
};
type Frame = { leaf: Leaf; width: number; view?: View };
type Hit = { x: number; width: number; run(): void };
type View = {
	owner: Owner;
	source: string;
	stream: boolean;
	buttons: boolean;
	light: boolean;
	marker: string;
	blocks: string[];
	figures: Map<string, Hit[]>;
	hits: Map<number, Hit>;
	input?: readonly string[];
	output?: readonly string[];
	pressed?: Hit;
};
type Hook = { current?: Frame; owners: Set<Owner>; views: WeakMap<Leaf, View>; restore(): void };

// One hook per host prototype, including reloads. Messages and actions belong to individual sessions.
const key = Symbol.for("pi-tui-md-renderer.v2");
const prototype = Markdown.prototype as unknown as Leaf & { [key]?: Hook };
const end = "\x1b\\";

export function install(owner: Owner) {
	if (typeof prototype.renderToken !== "function" || typeof prototype.render !== "function") return;
	const hook = prototype[key] ??= attach();
	hook.owners.add(owner);
	const leaves = new Set<WeakRef<Leaf>>();
	return {
		extend(source: string) {
			return extendMarkdown(source, owner.light());
		},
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
					blocks: [], figures: new Map(), hits: new Map(),
				};
				hook.views.set(leaf, view);
			}
			frame.view = view;
			decorate(leaf, view, frame.width);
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
		const frame: Frame = { leaf: this, width };
		const theme = this.theme;
		const override = Object.hasOwn(this, "renderToken") ? this.renderToken : undefined;
		hook.current = frame;
		try {
			const lines = render.call(this, width);
			const view = frame.view ?? hook.views.get(this);
			return view && (view.blocks.length || view.figures.size) ? bind(view, lines) : lines;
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
				event.x >= hit.x && event.x < hit.x + hit.width) {
				if (event.type === "press") view.pressed = hit;
				else if (event.type === "click") {
					if (view.pressed === hit && (event.clickCount ?? 1) === 1) hit.run();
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

function decorate(leaf: Leaf, view: View, outerWidth: number) {
	const original = leaf.renderToken;
	const style = defaultStyle(leaf.theme, view.light);
	const paint = paintTheme(view.light);
	leaf.theme = style.theme;
	let images = 0;
	let parent: "list" | "blockquote" | undefined;
	leaf.renderToken = function (token, width, next, context) {
		// Pi's Mermaid transformer rewrites diagrams as ANSI-styled inline code lines. Keep the
		// host colors and diagram width instead of applying inline-code background and 80-column wrapping.
		if (token.type === "paragraph" && mermaidLines(token.tokens)) {
			const previous = leaf.theme;
			leaf.theme = { ...previous, code: text => text };
			try { return original.call(leaf, token, width, next, context); }
			finally { leaf.theme = previous; }
		}
		// Alert-style blockquotes work inside lists and nested quotes too.
		if (token.type === "blockquote") {
			const alert = alertBlock(token, paint);
			if (alert) {
				const previous = leaf.theme;
				const outer = parent;
				parent = "blockquote";
				try {
					leaf.theme = {
						...style.theme, italic: text => text, quote: text => text,
						quoteBorder: text => paint.alert(alert.kind, text),
					};
					return original.call(leaf, alert.token, Math.min(width, readingWidth), next, context);
				} finally {
					leaf.theme = previous;
					parent = outer;
				}
			}
		}
		// Pi owns list prefixes and quote borders. Reuse this style for fences in list items.
		if (context || (parent && !(parent === "list" && token.type === "code"))) {
			return original.call(leaf, token, width, next, context);
		}
		if (token.type === "list") {
			parent = "list";
			try {
				return original.call(leaf, token, Math.min(width, readingWidth), next);
			} finally {
				parent = undefined;
			}
		}
		if (token.type === "blockquote") {
			const previous = leaf.theme;
			parent = "blockquote";
			try {
				leaf.theme = { ...style.theme, italic: text => text };
				return original.call(leaf, token, Math.min(width, readingWidth), next);
			} finally {
				leaf.theme = previous;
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
			const lines = figureLines(token.tokens[0] as Tokens.Image, width);
			if (next && next !== "space") lines.push("");
			return lines;
		}
		const rows = original.call(leaf, token, width, next, context);
		if (token.type === "paragraph" && width > readingWidth) {
			return rows.flatMap(row => wrapTextWithAnsi(row, readingWidth));
		}
		return rows;
	};

	function figureLines(image: Tokens.Image, width: number) {
		const max = images++ < 4 ? view.owner.images() : 0;
		const picture = max ? localImage(view.owner.root, image.href, width, max) : undefined;
		if (!picture) {
			const path = /^data:/i.test(image.href) ? "" : image.href;
			return [style.muted(stripTerminalSequences(image.text || image.title || path) || "Image")];
		}

		// Pi skips Markdown margins on image rows. Align them with the caption and prose.
		const { rows, columns } = picture;
		const title = stripTerminalSequences(image.title || image.text).replace(/\s+/g, " ").trim();
		const interactive = view.buttons && rows[0].startsWith("\x1b_G");
		const margin = Math.max(0, Math.floor((outerWidth - width) / 2));
		// Give very narrow portraits enough room for a readable label.
		const band = title ? Math.max(columns, Math.min(12, width)) : columns;
		const x = margin + Math.floor((band - columns) / 2);
		const lines = rows.map(row => row ? " ".repeat(x) + row : "");
		lines.push(...style.caption(title, band, interactive));
		if (interactive) {
			const run = () => view.owner.preview(rows[0], title);
			const body = { x, width: columns, run };
			const caption = { x: margin, width: band, run };
			view.figures.set(lines[0], lines.map((_, i) => i < rows.length ? body : caption));
		}
		return lines;
	}
}

// Each view carries its own marker across wrapper lifetimes and repeated resizes.
function buttonAnchor(view: View, text: string) {
	let index = view.blocks.indexOf(text);
	if (index < 0) index = view.blocks.push(text) - 1;
	return view.marker + index + end;
}

type Callout = { kind: AlertKind; icon: string };

// GitHub alert types and the full Obsidian callout type/alias set.
const callouts: Record<string, Callout> = {
	note: { kind: "NOTE", icon: "ℹ" },
	abstract: { kind: "NOTE", icon: "▣" }, summary: { kind: "NOTE", icon: "▣" }, tldr: { kind: "NOTE", icon: "▣" },
	info: { kind: "NOTE", icon: "ℹ" }, todo: { kind: "NOTE", icon: "☐" },
	tip: { kind: "TIP", icon: "✦" }, hint: { kind: "TIP", icon: "✦" },
	important: { kind: "IMPORTANT", icon: "❗" },
	success: { kind: "TIP", icon: "✓" }, check: { kind: "TIP", icon: "✓" }, done: { kind: "TIP", icon: "✓" },
	question: { kind: "QUESTION", icon: "?" }, help: { kind: "QUESTION", icon: "?" }, faq: { kind: "QUESTION", icon: "?" },
	warning: { kind: "WARNING", icon: "⚠" }, attention: { kind: "WARNING", icon: "⚠" },
	caution: { kind: "CAUTION", icon: "⛔" },
	failure: { kind: "CAUTION", icon: "✗" }, fail: { kind: "CAUTION", icon: "✗" }, missing: { kind: "CAUTION", icon: "✗" },
	danger: { kind: "CAUTION", icon: "⛔" }, error: { kind: "CAUTION", icon: "⛔" },
	bug: { kind: "CAUTION", icon: "✖" },
	example: { kind: "IMPORTANT", icon: "✎" },
	quote: { kind: "QUOTE", icon: "❝" }, cite: { kind: "QUOTE", icon: "❝" },
};

// Obsidian callouts (also covering GitHub alerts): optional fold marker and custom title.
function alertBlock(token: Token, paint: ReturnType<typeof paintTheme>) {
	const tokens = (token as Tokens.Blockquote).tokens;
	const first = tokens?.[0];
	if (!first || first.type !== "paragraph") return;
	const header = (first.text ?? "").split("\n", 1)[0].trimEnd();
	const match = /^\[!([^\]\s]+)\]([+-])?(?:[ \t]+(.*))?$/.exec(header);
	if (!match) return;
	const style = callouts[match[1].toLowerCase()] ?? { kind: "NOTE" as const, icon: "ℹ" };
	const title = match[3]?.trim() || match[1].toUpperCase();
	const inline = [...((first as Tokens.Paragraph).tokens ?? [])];
	let body = stripCalloutHeader(inline);
	let rest = tokens!.slice(1);
	if (!body.length && rest[0]?.type === "space") rest = rest.slice(1);
	if (!body.length && rest[0]?.type === "paragraph") {
		body = [...((rest[0] as Tokens.Paragraph).tokens ?? [])];
		rest = rest.slice(1);
		if (rest[0]?.type === "space") rest = rest.slice(1);
	}
	const label = paint.alert(style.kind, `${style.icon} ${title}`);
	const labelTokens: Token[] = [{ type: "text", raw: label, text: label } as Token];
	if (body.length) labelTokens.push({ type: "br", raw: "\n", text: "\n" } as Token, ...body);
	const paragraph = {
		type: "paragraph", raw: label, text: label, tokens: labelTokens,
	} as unknown as Token;
	return { kind: style.kind, token: { ...token, tokens: [paragraph, ...rest] } as Token };
}

function stripCalloutHeader(tokens: Token[]) {
	const body: Token[] = [];
	let header = true;
	for (const token of tokens) {
		if (!header) {
			body.push(token);
			continue;
		}
		if (token.type === "br") {
			header = false;
			continue;
		}
		if (token.type === "text" && typeof token.text === "string") {
			const at = token.text.indexOf("\n");
			if (at < 0) continue;
			header = false;
			const rest = token.text.slice(at + 1);
			if (rest) {
				const raw = typeof token.raw === "string" && token.raw.includes("\n") ? token.raw.slice(token.raw.indexOf("\n") + 1) : rest;
				body.push({ ...token, text: rest, raw } as Token);
			}
		}
		// Non-text tokens before the first newline belong to the header/title line.
	}
	return body;
}

function mermaidLines(tokens: Token[] | undefined) {
	let styled = false;
	if (!tokens?.length) return false;
	for (const token of tokens) {
		if (token.type === "br") continue;
		if (token.type !== "codespan") return false;
		if (/\x1b\[/.test((token as Tokens.Codespan).text)) styled = true;
	}
	return styled;
}

function isFence(raw: string) {
	return /^ {0,3}(`{3,}|~{3,})/.test(raw);
}

export function closedFence(raw: string) {
	const fence = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
	const last = /\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/.exec(raw)?.[1];
	return !!fence && !!last && last.startsWith(fence);
}

// Resolve clicks after Pi wraps and pads lines. The private code markers
// stay in Pi's block cache, never in terminal output, the clipboard or history.
function bind(view: View, lines: readonly string[]) {
	if (view.input === lines && view.output) return view.output;
	view.input = lines;
	view.hits.clear();
	view.pressed = undefined;
	const tabs = view.blocks.length ? sourceBlocks(view) : [];
	const figures = view.figures;
	view.figures = new Map();
	let index = 0;
	view.output = lines.map((line, y) => {
		// Use the exact native upload from this render. Cached blocks may survive a resize.
		const figure = figures.get(line);
		if (figure) {
			view.figures.set(line, figure);
			figure.forEach((hit, offset) => view.hits.set(y + offset, hit));
			return line;
		}
		const start = line.indexOf(view.marker);
		if (start < 0) return line;
		const next = line.indexOf(end, start);
		const code = view.blocks[Number(line.slice(start + view.marker.length, next))];
		const raw = tabs[index++];
		const text = raw?.replaceAll("\t", "   ") === code ? raw : code;
		const before = line.slice(0, start);
		if (text) {
			view.hits.set(y, { x: visibleWidth(before), width: visibleWidth(copyLabel), run: () => view.owner.copy(text) });
		}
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
