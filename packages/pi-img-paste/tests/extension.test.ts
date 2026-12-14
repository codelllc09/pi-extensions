import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { initTheme, UserMessageComponent, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, getOsc8LinkAtColumn, setCapabilities, stripTerminalSequences } from "@earendil-works/pi-tui";
import registerPaste from "../img-paste";

type Hook = (event: object, ctx: any) => unknown;
type Transform = (markdown: string, options: { messageType: string }) => string;
interface Harness {
	hooks: Record<string, Hook>;
	entries: Record<string, unknown>[];
	transform: Transform | undefined;
}

/** Minimal mock of the extension runtime: captures registrations. */
function harness(): Harness {
	const h: Harness = { hooks: {}, entries: [], transform: undefined };
	const pi = {
		on(name: string, handler: Hook) {
			h.hooks[name] = handler;
		},
		registerMarkdownTransformer(fn: Transform) {
			h.transform = fn;
		},
		appendEntry(customType: string, data: string) {
			h.entries.push({ type: "custom", customType, data });
		},
	};
	registerPaste(pi as unknown as ExtensionAPI);
	return h;
}

const first = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
const second = join(tmpdir(), `pi-clipboard-${randomUUID()}.jpg`);
const user = { messageType: "user" };
const live = { role: "user", content: [{ type: "text", text: `See [image: ${second}] and ${first}` }] };
const strip = (s: string) => stripTerminalSequences(s);

describe("figure links in the transcript", () => {
	const h = harness();
	const entries: Record<string, unknown>[] = [{ type: "message", message: { role: "user", content: first } }];
	const ctx = { mode: "tui", sessionManager: { getEntries: () => entries } };
	const render = (markdown: string) => strip(h.transform!(markdown, user));

	beforeAll(async () => {
		await h.hooks.session_start({}, ctx);
		await h.hooks.message_start({ message: live }, ctx);
	});

	it("registers the session hooks, the input hook, and the markdown transformer", () => {
		for (const name of ["session_shutdown", "session_start", "message_start", "input"]) {
			expect(h.hooks[name]).toBeTypeOf("function");
		}
		expect(h.transform).toBeTypeOf("function");
	});

	it("renders one link per figure, each with its file URL", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const rendered = h.transform!(live.content[0].text, user);
		expect(strip(rendered)).toBe("See [fig2] and [fig1]");
		expect(getOsc8LinkAtColumn(rendered, 4)).toBe(pathToFileURL(second).href);
		expect(getOsc8LinkAtColumn(rendered, 15)).toBe(pathToFileURL(first).href);
		expect(h.transform!(first, { messageType: "assistant" })).toBe(first);
		expect(live.content[0].text).toBe(`See [image: ${second}] and ${first}`);
	});

	it("falls back to plain labels without hyperlinks", () => {
		setCapabilities({ images: null, trueColor: false, hyperlinks: false });
		expect(render(live.content[0].text)).toBe("See [fig2] and [fig1]");
	});

	it("keeps the numbering when the session is replayed and renumbers an empty one", async () => {
		entries.push({ type: "message", message: live });
		await h.hooks.session_start({}, ctx);
		expect(render(live.content[0].text)).toBe("See [fig2] and [fig1]");

		await h.hooks.session_start({}, { ...ctx, sessionManager: { getEntries: () => [] } });
		expect(render(first)).toBe(first);
		await h.hooks.message_start({ message: live }, ctx);
		expect(render(live.content[0].text)).toBe("See [fig1] and [fig2]");
		// New figures are recorded under this extension's entry type.
		expect(h.entries.slice(-2)).toEqual([
			{ type: "custom", customType: "pi-img-paste-figure", data: { path: second, number: 1 } },
			{ type: "custom", customType: "pi-img-paste-figure", data: { path: first, number: 2 } },
		]);
	});

	it("still reads the figure entries pi-look wrote", async () => {
		const legacy = [{ type: "custom", customType: "pi-look-figure", data: first }];
		await h.hooks.session_start({}, { ...ctx, sessionManager: { getEntries: () => legacy } });
		expect(render(first)).toBe("[fig1]");
	});
});

describe("input hook", () => {
	const h = harness();

	it("attaches a pasted image for vision models only, never twice", async () => {
		rmSync(first, { force: true });
		writeFileSync(first, "image bytes", { flag: "wx" });
		try {
			const input = { source: "interactive", text: `Check ${first}` };
			expect(await h.hooks.input(input, { model: { input: ["text"] } })).toBeUndefined();
			const vision = await h.hooks.input(input, { model: { input: ["text", "image"] } }) as {
				text: string; images: unknown[];
			};
			expect(vision.text).toBe(`Check [image: ${first}]`);
			expect(vision.images).toEqual([{ type: "image", mimeType: "image/png", data: Buffer.from("image bytes").toString("base64") }]);
			const attached = { ...input, images: vision.images };
			expect(await h.hooks.input(attached, { model: { input: ["text", "image"] } })).toEqual(vision);
		} finally {
			rmSync(first);
		}
	});
});

interface EditorLike {
	text: string;
	submitted: string | undefined;
	onSubmit?: (value: string) => void;
	getText(): string;
	setText(text: string): void;
	insertTextAtCursor(text: string): void;
	addToHistory?(text: string): void;
	expandedText?: string;
}

describe("draft labels in the editor", () => {
	const h = harness();
	let factory: ((tui: unknown) => EditorLike) | undefined;
	const composed = { count: 0 };
	const editorLike = (): EditorLike => ({
		text: "", submitted: undefined,
		getText() { return this.text; },
		setText(text) { this.text = text; },
		insertTextAtCursor(text) { this.text += text; },
	});
	// The host creates the editor, installs onSubmit, and then restores the draft.
	const draftCtx = {
		mode: "tui",
		// Session replay reads what appendEntry recorded.
		sessionManager: { getEntries: () => h.entries },
		ui: {
			getEditorComponent: () => (tui: unknown) => { composed.count++; return editorLike(); },
			setEditorComponent(next: NonNullable<typeof factory>) { factory = next; },
		},
	};
	const openDraft = async (text: string, tui?: unknown) => {
		await h.hooks.session_start({}, draftCtx);
		await new Promise((resolve) => setTimeout(resolve, 0));
		const editor = factory!(tui as never);
		editor.onSubmit = (value) => { editor.submitted = value; };
		editor.setText(text);
		return editor;
	};

	it("shortens pasted paths to labels and keeps sent numbers across reloads", async () => {
		let draft = await openDraft(`See ${first}`);
		expect(draft.getText()).toBe("See [fig1]");
		draft.insertTextAtCursor(" ");
		draft.insertTextAtCursor(second);
		expect(draft.getText()).toBe("See [fig1] [fig2]");
		expect(h.entries).toHaveLength(2);
		expect(h.entries.map((entry) => entry.data)).toEqual([
			{ path: first, number: 1, draft: true },
			{ path: second, number: 2, draft: true },
		]);
		await h.hooks.message_start({ message: { role: "user", content: `See [image: ${first}] [image: ${second}]` } }, draftCtx);
		expect(h.entries).toHaveLength(4);

		// Sent figures keep their numbers and paths across reloads.
		draft = await openDraft("See [fig2]");
		expect(composed.count).toBe(2);
		expect(draft.getText()).toBe("See [fig2]");
		expect(await h.hooks.input({ source: "interactive", text: draft.getText() }, { model: { input: ["text"] } }))
			.toEqual({ action: "transform", text: `See [image: ${second}]` });
		expect(await h.hooks.input({ source: "interactive", text: "[fig99]" }, {})).toBeUndefined();
		expect(await h.hooks.input({ source: "extension", text: "[fig2]" }, {})).toBeUndefined();
	});

	it("restores bare paths inside commands", async () => {
		const draft = await openDraft("! cat [fig2]");
		draft.onSubmit!("! cat [fig2]");
		expect(draft.submitted).toBe(`! cat ${second}`);
		draft.setText("! cat ");
		draft.insertTextAtCursor(second);
		expect(draft.getText()).toBe(`! cat ${second}`);
	});

	it("places one chip per referenced figure at the end of a sent message, until shutdown", async () => {
		initTheme("dark");
		const document = new Container();
		const chat = new Container();
		document.addChild(chat);
		await openDraft("", { mode: "regular", children: [document] });
		const message = new UserMessageComponent(`See ${first} again ${first} then ${second}`, undefined, 1, [h.transform!]);
		chat.addChild(message);
		const chipLines = (width = 100) => message.render(width).map(strip).filter((line) => line.includes("▧"));
		expect(chipLines()).toEqual(["  ▧ [fig1]   ▧ [fig2]"]);
		expect(chipLines(18)).toEqual(["  ▧ [fig1]", "  ▧ [fig2]"]);
		message.setOutputPad(2);
		expect(chipLines()).toEqual(["  ▧ [fig1]   ▧ [fig2]"]);
		await h.hooks.session_shutdown({}, {});
		expect(chipLines()).toEqual([]);
	});
});

describe("draft figure numbering", () => {
	const h = harness();
	let factory: ((tui: unknown) => EditorLike) | undefined;
	let currentEditor: EditorLike | undefined;
	const ctx = {
		mode: "tui",
		sessionManager: { getEntries: () => h.entries },
		ui: {
			getEditorComponent: () => () => ({
				text: "", submitted: undefined,
				getText() { return this.text; },
				getEditorText() { return this.expandedText ?? this.text; },
				setText(text: string) { this.text = text; },
				insertTextAtCursor(text: string) { this.text += text; },
				addToHistory() {},
			} as EditorLike),
			getEditorText: () => currentEditor?.getText() ?? "",
			setEditorComponent(next: NonNullable<typeof factory>) { factory = next; },
		},
	};
	const open = async (text: string) => {
		await h.hooks.session_start({}, ctx);
		await new Promise((resolve) => setTimeout(resolve, 0));
		const editor = factory!(undefined);
		currentEditor = editor;
		editor.onSubmit = (value) => { editor.submitted = value; };
		editor.setText(text);
		return editor;
	};

	it("reuses numbers of deleted unsent figures and pins submitted ones", async () => {
		h.entries.length = 0;
		const draft = await open(`See ${first}`);
		expect(draft.getText()).toBe("See [fig1]");
		draft.setText("");
		draft.insertTextAtCursor(second);
		expect(draft.getText()).toBe("[fig1]");
		expect(h.entries).toHaveLength(2);
		expect(h.entries.at(-1)).toEqual({
			type: "custom", customType: "pi-img-paste-figure", data: { path: second, number: 1, draft: true },
		});

		// Submitting pins the figure before message_start so queued/history labels stay stable.
		expect(await h.hooks.input({ source: "interactive", text: draft.getText() }, { model: { input: ["text"] } }))
			.toEqual({ action: "transform", text: `[image: ${second}]` });
		expect(h.entries).toHaveLength(3);
		expect(h.entries.at(-1)).toEqual({
			type: "custom", customType: "pi-img-paste-figure", data: { path: second, number: 1 },
		});
		await h.hooks.message_start({ message: { role: "user", content: `[image: ${second}]` } }, ctx);
		expect(h.entries).toHaveLength(3);
		draft.setText("");
		draft.insertTextAtCursor(first);
		expect(draft.getText()).toBe("[fig2]");
	});

	it("pins onSubmit labels before Pi defers the input hook (compaction queue)", async () => {
		h.entries.length = 0;
		const draft = await open(`See ${first}`);
		expect(draft.getText()).toBe("See [fig1]");
		draft.onSubmit!("See [fig1]");
		expect(draft.submitted).toBe("See [fig1]");
		expect(h.entries.at(-1)).toEqual({
			type: "custom", customType: "pi-img-paste-figure", data: { path: first, number: 1 },
		});
		draft.setText("");
		draft.insertTextAtCursor(second);
		expect(draft.getText()).toBe("[fig2]");
		// The queued raw label still resolves to the submitted first image.
		expect(await h.hooks.input({ source: "interactive", text: draft.submitted }, { model: { input: ["text"] } }))
			.toEqual({ action: "transform", text: "See [image: " + first + "]" });
	});

	it("pins labels queued via addToHistory before the draft is cleared", async () => {
		h.entries.length = 0;
		const draft = await open(`See ${first}`);
		expect(draft.getText()).toBe("See [fig1]");
		draft.addToHistory!("See [fig1]");
		expect(h.entries.at(-1)).toEqual({
			type: "custom", customType: "pi-img-paste-figure", data: { path: first, number: 1 },
		});
		draft.setText("");
		draft.insertTextAtCursor(second);
		expect(draft.getText()).toBe("[fig2]");
		expect(await h.hooks.input({ source: "interactive", text: "See [fig1]" }, { model: { input: ["text"] } }))
			.toEqual({ action: "transform", text: `See [image: ${first}]` });
	});

	it("prunes a replaced draft before numbering restored raw paths", async () => {
		h.entries.length = 0;
		const draft = await open(`See ${first}`);
		expect(draft.getText()).toBe("See [fig1]");
		draft.setText(`See ${second}`);
		expect(draft.getText()).toBe("See [fig1]");
	});

	it("treats a collapsed paste as visible draft text when pasting an image", async () => {
		h.entries.length = 0;
		const draft = await open("[paste #1 +20 lines]");
		draft.expandedText = "#!/bin/bash\necho hi";
		draft.insertTextAtCursor(second);
		expect(draft.getText()).toBe("[paste #1 +20 lines][fig1]");
	});

	it("keeps unsent draft labels resolvable after reload", async () => {
		h.entries.length = 0;
		let draft = await open(`See ${first}`);
		expect(draft.getText()).toBe("See [fig1]");
		expect(h.entries).toEqual([
			{ type: "custom", customType: "pi-img-paste-figure", data: { path: first, number: 1, draft: true } },
		]);
		draft = await open("See [fig1]");
		expect(draft.getText()).toBe("See [fig1]");
		expect(await h.hooks.input({ source: "interactive", text: draft.getText() }, { model: { input: ["text"] } }))
			.toEqual({ action: "transform", text: `See [image: ${first}]` });
	});

	it("reuses a hole left by an explicit figure number on replay", async () => {
		h.entries.length = 0;
		const replay = {
			...ctx,
			sessionManager: { getEntries: () => [
				{ type: "custom", customType: "pi-img-paste-figure", data: { path: second, number: 2 } },
			] },
		};
		await h.hooks.session_start({}, replay);
		await new Promise((resolve) => setTimeout(resolve, 0));
		const editor = factory!(undefined);
		editor.onSubmit = () => {};
		editor.setText(`See ${first}`);
		expect(editor.getText()).toBe("See [fig1]");
	});

	it("reuses the lowest free draft number without renumbering retained labels", async () => {
		h.entries.length = 0;
		const third = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
		const draft = await open(`See ${first}`);
		draft.insertTextAtCursor(" ");
		draft.insertTextAtCursor(second);
		expect(draft.getText()).toBe("See [fig1] [fig2]");
		draft.setText("See [fig2]");
		draft.insertTextAtCursor(third);
		expect(draft.getText()).toBe("See [fig2][fig1]");

		await h.hooks.message_start({ message: { role: "user", content: `[image: ${second}]` } }, ctx);
		expect(h.entries.at(-1)).toEqual({
			type: "custom", customType: "pi-img-paste-figure", data: { path: second, number: 2 },
		});
	});
});

describe("draft thumbnails above the editor", () => {
	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
	const firstThumb = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
	const secondThumb = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);

	it("mounts an aboveEditor widget that shows one row of thumbnails and wraps when narrow", async () => {
		writeFileSync(firstThumb, Buffer.from(png, "base64"));
		writeFileSync(secondThumb, Buffer.from(png, "base64"));
		const h = harness();
		let factory: ((tui: unknown) => EditorLike) | undefined;
		const widgetSlots = new Map<string, { render(width: number): string[]; dispose?(): void }>();
		const calls: { key: string; content: unknown; options: unknown }[] = [];
		const widgetTui = { mode: "fullscreen", requestRender() {}, terminal: { columns: 80, rows: 40 } };
		try {
			const ctx = {
				mode: "tui",
				sessionManager: { getEntries: () => [
					{ type: "message", message: { role: "user", content: `${firstThumb} ${secondThumb}` } },
				] },
				ui: {
					getEditorComponent: () => () => ({
						text: "",
						getText() { return this.text; },
						setText(text: string) { this.text = text; },
						insertTextAtCursor(text: string) { this.text += text; },
					} as EditorLike),
					setEditorComponent(next: NonNullable<typeof factory>) { factory = next; },
					setWidget(key: string, content: unknown, options: unknown) {
						calls.push({ key, content, options });
						const existing = widgetSlots.get(key);
						existing?.dispose?.();
						if (typeof content === "function") {
							widgetSlots.set(key, content(widgetTui, {}));
						} else {
							widgetSlots.delete(key);
						}
					},
				},
			};
			await h.hooks.session_start({}, ctx);
			await new Promise((resolve) => setTimeout(resolve, 0));
			const editor = factory!(undefined);
			editor.onSubmit = () => {};
			editor.setText("See [fig1] and [fig2]");
			const registration = calls.find((call) => call.options !== undefined);
			expect(registration?.options).toEqual({ placement: "aboveEditor" });
			const widget = widgetSlots.get(registration!.key)!;
			setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
			let lines: string[] = [];
			for (let attempt = 0; attempt < 200 && (lines.join("").match(/\x1b_G/g) ?? []).length < 2; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 20));
				lines = widget.render(80);
			}
			expect(lines).toHaveLength(3);
			expect(lines[0]).toBe("  ┌──┐ ┌──┐");
			expect(lines[1].match(/\x1b_G/g)).toHaveLength(2);
			expect(lines[1]).toContain("\x1b[4G");
			expect(lines[1]).toContain("\x1b[9G");
			expect(lines[2]).toBe("  └──┘ └──┘");
			const narrow = widget.render(10);
			expect(narrow).toHaveLength(6);
			expect(narrow.map((line) => line.match(/\x1b_G/g)?.length ?? 0)).toEqual([0, 1, 0, 0, 1, 0]);
			editor.setText("See [fig2]");
			expect(widget.render(80)[1].match(/\x1b_G/g)).toHaveLength(1);
			await h.hooks.session_shutdown({}, {});
			expect(widget.render(80)).toEqual([]);
		} finally {
			rmSync(firstThumb, { force: true });
			rmSync(secondThumb, { force: true });
		}
	}, 10_000);

	it("reloads the thumbnail when a reused number points to a new path", async () => {
		writeFileSync(firstThumb, Buffer.from(png, "base64"));
		writeFileSync(secondThumb, Buffer.from(png, "base64"));
		const h = harness();
		let factory: ((tui: unknown) => EditorLike) | undefined;
		const widgetSlots = new Map<string, { render(width: number): string[]; dispose?(): void }>();
		const widgetTui = { mode: "fullscreen", requestRender() {}, terminal: { columns: 80, rows: 40 } };
		try {
			const ctx = {
				mode: "tui",
				sessionManager: { getEntries: () => [] },
				ui: {
					getEditorComponent: () => () => ({
						text: "",
						getText() { return this.text; },
						setText(text: string) { this.text = text; },
						insertTextAtCursor(text: string) { this.text += text; },
					} as EditorLike),
					setEditorComponent(next: NonNullable<typeof factory>) { factory = next; },
					setWidget(key: string, content: unknown) {
						const existing = widgetSlots.get(key);
						existing?.dispose?.();
						if (typeof content === "function") widgetSlots.set(key, content(widgetTui, {}));
						else widgetSlots.delete(key);
					},
				},
			};
			await h.hooks.session_start({}, ctx);
			await new Promise((resolve) => setTimeout(resolve, 0));
			const editor = factory!(undefined);
			editor.onSubmit = () => {};
			const widget = widgetSlots.get("pi-img-paste:draft-figures")!;
			setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
			const imageId = (lines: string[]) => /\x1b_G[^;]*\bi=(\d+)/.exec(lines.join(""))?.[1];
			editor.setText(firstThumb);
			expect(editor.getText()).toBe("[fig1]");
			let firstId: string | undefined;
			for (let attempt = 0; attempt < 200 && !firstId; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 20));
				firstId = imageId(widget.render(80));
			}
			expect(firstId).toBeDefined();
			editor.setText("");
			editor.insertTextAtCursor(secondThumb);
			expect(editor.getText()).toBe("[fig1]");
			let secondId: string | undefined;
			for (let attempt = 0; attempt < 200 && (!secondId || secondId === firstId); attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 20));
				secondId = imageId(widget.render(80));
			}
			expect(secondId).toBeDefined();
			expect(secondId).not.toBe(firstId);
			await h.hooks.session_shutdown({}, {});
		} finally {
			rmSync(firstThumb, { force: true });
			rmSync(secondThumb, { force: true });
		}
	}, 10_000);
});
