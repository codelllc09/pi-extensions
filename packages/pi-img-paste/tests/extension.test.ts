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
			{ type: "custom", customType: "pi-img-paste-figure", data: second },
			{ type: "custom", customType: "pi-img-paste-figure", data: first },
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
		const editor = factory!(tui as never);
		editor.onSubmit = (value) => { editor.submitted = value; };
		editor.setText(text);
		return editor;
	};

	it("shortens pasted paths to labels and keeps their numbers across reloads", async () => {
		let draft = await openDraft(`See ${first}`);
		expect(draft.getText()).toBe("See [fig1]");
		draft.insertTextAtCursor(" ");
		draft.insertTextAtCursor(second);
		expect(draft.getText()).toBe("See [fig1] [fig2]");
		expect(h.entries).toHaveLength(2);

		// Deleting the first paste and reloading preserves the second number and path.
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
