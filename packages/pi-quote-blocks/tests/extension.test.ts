import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionUIContext, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { getKeybindings, matchesKey } from "@earendil-works/pi-tui";
import factory, { deadAltShiftKeys, keysFor, SHORTCUT } from "../quote-blocks";

beforeEach(() => {
	for (const name of ["PI_QUOTE_KEY_QUOTE", "PI_QUOTE_KEY_FOLD", "PI_QUOTE_KEY_MANAGE"]) {
		vi.stubEnv(name, undefined);
	}
});
afterEach(() => vi.unstubAllEnvs());

/** Minimal mock of the extension runtime: captures registrations. */
function harness(register = factory) {
	const shortcuts: Record<string, { description: string; handler: (ctx: unknown) => Promise<void> }> = {};
	const commands: Record<string, { description: string; handler: (args: string, ctx: unknown) => Promise<void> }> = {};
	const events: Record<string, (event: unknown, ctx?: unknown) => Promise<unknown>> = {};

	let draft = "";
	const notes: Array<[string, string]> = [];
	let widgetFactory: ((tui: unknown, theme: unknown) => { render(width: number): string[] }) | undefined;
	let editorNext: string | undefined; // undefined = cancelled; "unsupported" = no ctx.ui.editor
	const editorCalls: Array<[string, string | undefined]> = [];
	const selectQueue: Array<string | undefined> = [];
	const confirmQueue: Array<boolean> = [];
	const selectCalls: Array<[string, string[]]> = [];
	const customKeys: string[] = [];
	let customModeCurrent: "custom" | "select-fallback" = "custom";
	let customCalls = 0;
	let customResult: unknown;
	let customRenderLinesCurrent: string[] = [];

	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd: tmpdir(),
		ui: {
			theme: { fg: (_c: string, t: string) => t },
			setWidget: (_key: string, content: unknown) => {
				if (typeof content === "function") widgetFactory = content as typeof widgetFactory;
			},
			// Faithful to pi: RPC mode has no editor and reads "" every time
			// (dist/rpc-mode.js getEditorText). The /quotes listing branch runs there.
			getEditorText: () => ((ctx as unknown as { mode: string }).mode === "tui" ? draft : ""),
			setEditorText: (t: string) => {
				draft = t;
			},
			pasteToEditor: (t: string) => {
				draft += t;
			},
			notify: (message: string, type?: string) => notes.push([type ?? "info", message]),
			select: (title: string, options: string[]) => {
				selectCalls.push([title, options]);
				return Promise.resolve(selectQueue.shift());
			},
			confirm: (_title: string, _message: string) => Promise.resolve(confirmQueue.shift() ?? false),
			get custom() {
				if (customModeCurrent === "select-fallback") return undefined;
				return (
					factory: (
						tui: { requestRender(): void },
						theme: { fg(_c: string, t: string): string },
						keybindings: { matches(data: string, action: string): boolean },
						done: (result: unknown) => void,
					) => { render(width: number): string[]; handleInput(data: string): void; invalidate(): void },
				) => {
					customCalls += 1;
					customResult = undefined;
					const component = factory(
						{ requestRender: () => {} },
						{ fg: (_c, t) => t },
						{ matches: (data, action) => data === action },
						(result) => {
							customResult = result;
						},
					);
					for (const key of customKeys.splice(0)) component.handleInput(key);
					customRenderLinesCurrent = component.render(80);
					return Promise.resolve(customResult);
				};
			},
			get editor() {
				return editorNext === "unsupported"
					? undefined
					: (title: string, prefill?: string) => {
							editorCalls.push([title, prefill]);
							return editorNext;
						};
			},
		},
		sessionManager: {
			getBranch: () =>
				branch as Array<Record<string, unknown>>,
		},
	};
	let branch: Array<Record<string, unknown>> = [];

	const pi = {
		registerShortcut: (key: string, def: { description: string; handler: (ctx: unknown) => Promise<void> }) => {
			shortcuts[key] = def;
		},
		registerCommand: (name: string, def: { description: string; handler: (args: string, ctx: unknown) => Promise<void> }) => {
			commands[name] = def;
		},
		on: (event: string, handler: (event: unknown, ctx?: unknown) => Promise<unknown>) => {
			events[event] = handler;
		},
	};
	register(pi as unknown as ExtensionAPI);

	return {
		shortcuts,
		commands,
		events,
		ctx,
		notes,
		editorCalls,
		selectCalls,
		selectQueue,
		confirmQueue,
		customKeys,
		get customCalls() {
			return customCalls;
		},
		get customRenderLines() {
			return customRenderLinesCurrent;
		},
		set customMode(mode: "custom" | "select-fallback") {
			customModeCurrent = mode;
		},
		get draft() {
			return draft;
		},
		set draft(value: string) {
			draft = value;
		},
		set branch(value: Array<Record<string, unknown>>) {
			branch = value;
		},
		set editorNext(value: string | undefined) {
			editorNext = value;
		},
		widget() {
			if (!widgetFactory) throw new Error("widget not installed");
			return widgetFactory({ requestRender: () => {} }, ctx.ui.theme);
		},
		render(width = 80): string[] {
			if (!widgetFactory) throw new Error("widget not installed");
			return widgetFactory!({ requestRender: () => {} }, ctx.ui.theme).render(width);
		},
		lastNote: () => notes[notes.length - 1]?.[1] ?? "",
	};
}

describe("shortcut configuration (PI_QUOTE_KEY_*)", () => {
	it("uses the platform default for a missing or empty quote override", () => {
		expect(keysFor("quote")).toEqual([SHORTCUT]);
		process.env.PI_QUOTE_KEY_QUOTE = " , ";
		expect(keysFor("quote")).toEqual([SHORTCUT]);
		expect(keysFor("fold")).toEqual(["alt+h"]);
		expect(keysFor("manage")).toEqual(["alt+e"]);
	});

	it("keeps Linux keys even when the environment mentions WSL", async () => {
		vi.stubEnv("WSL_DISTRO_NAME", "Test");
		vi.resetModules();
		const { default: register } = await vi.importActual<typeof import("../quote-blocks")>("../quote-blocks");
		const h = harness(register);
		const windows = process.platform === "win32";
		expect(Object.keys(h.shortcuts).sort()).toEqual(["alt+e", "alt+h", windows ? "alt+r" : "alt+q"]);
		await h.shortcuts["alt+e"].handler(h.ctx);
		expect(h.lastNote()).toContain(windows ? "Alt+R" : "Alt+Q");
	});

	it("env override: single key, comma list, normalization, empty fallback", () => {
		process.env.PI_QUOTE_KEY_FOLD = "ctrl+alt+f";
		expect(keysFor("fold")).toEqual(["ctrl+alt+f"]);

		process.env.PI_QUOTE_KEY_FOLD = " Alt+R , alt+r , ctrl+alt+j ";
		expect(keysFor("fold")).toEqual(["alt+r", "ctrl+alt+j"]); // trimmed, lowercased, deduped

		process.env.PI_QUOTE_KEY_FOLD = "  ";
		expect(keysFor("fold")).toEqual(["alt+h"]); // empty → default
	});

	it("configured keys are what get registered", () => {
		process.env.PI_QUOTE_KEY_MANAGE = "alt+m,ctrl+alt+m";
		const h = harness();
		expect(Object.keys(h.shortcuts)).toEqual(
			expect.arrayContaining(["alt+m", "ctrl+alt+m"]),
		);
		expect(Object.keys(h.shortcuts)).not.toContain("alt+e");
	});

	it("shows the first configured quote key in every empty-state hint", async () => {
		vi.stubEnv("PI_QUOTE_KEY_QUOTE", " Alt+J,ctrl+alt+j");
		vi.stubEnv("PI_QUOTE_CLIPBOARD", "0");
		vi.resetModules();
		const { default: register } = await vi.importActual<typeof import("../quote-blocks")>("../quote-blocks");
		const h = harness(register);
		expect(h.shortcuts["alt+j"]).toBeDefined();
		expect(h.shortcuts["ctrl+alt+j"]).toBeDefined();
		expect(h.shortcuts[SHORTCUT]).toBeUndefined();
		await h.shortcuts["alt+e"].handler(h.ctx);
		expect(h.lastNote()).toContain("Alt+J");
		await h.commands.quotes.handler("", h.ctx);
		expect(h.lastNote()).toContain("Alt+J");
		await h.shortcuts["ctrl+alt+j"].handler(h.ctx);
		expect(h.lastNote()).toContain("then press Alt+J.");
	});

	it("skips keys assigned to the manager, fold, or a reserved Pi action", async () => {
		vi.stubEnv("PI_QUOTE_KEY_QUOTE", "alt+e,alt+h,ctrl+c,alt+j,ctrl+alt+j");
		vi.stubEnv("PI_QUOTE_CLIPBOARD", "0");
		vi.resetModules();
		const { default: register } = await vi.importActual<typeof import("../quote-blocks")>("../quote-blocks");
		const h = harness(register);
		await h.shortcuts["alt+e"].handler(h.ctx);
		expect(h.lastNote()).toContain("Alt+J");
		await h.shortcuts["ctrl+alt+j"].handler(h.ctx);
		expect(h.lastNote()).toContain("then press Alt+J.");
		h.ctx.mode = "rpc";
		await h.commands.quotes.handler("", h.ctx);
		expect(h.lastNote()).toContain("Alt+J");
	});

	it("uses Pi's current bindings even after the factory ran", async () => {
		vi.stubEnv("PI_QUOTE_KEY_QUOTE", "alt+x,alt+j");
		const h = harness();
		const spy = vi.spyOn(getKeybindings(), "getKeys");
		try {
			spy.mockImplementation(action => action === "app.interrupt" ? ["alt+x"] : []);
			await h.shortcuts["alt+e"].handler(h.ctx);
			expect(h.lastNote()).toContain("Alt+J");
			spy.mockReturnValue([]);
			await h.shortcuts["alt+e"].handler(h.ctx);
			expect(h.lastNote()).toContain("Alt+X");
		} finally {
			spy.mockRestore();
		}
	});

	it("offers a remapping hint when all quote keys are taken", async () => {
		vi.stubEnv("PI_QUOTE_KEY_QUOTE", "ctrl+c,alt+e");
		const h = harness();
		await h.shortcuts["alt+e"].handler(h.ctx);
		expect(h.lastNote()).toContain("PI_QUOTE_KEY_QUOTE");
		expect(h.lastNote()).not.toContain("Ctrl+C");
	});

	it("shows an available fold key or the unfold command on a collapsed card", async () => {
		for (const [keys, hint] of [["alt+e,alt+x", "alt+x"], ["alt+e", "/quotes unfold"]]) {
			vi.stubEnv("PI_QUOTE_KEY_FOLD", keys);
			const h = harness();
			await h.events.session_start({ reason: "startup" }, h.ctx);
			h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "one" }] } }];
			await h.commands.quote.handler("", h.ctx);
			await h.commands.quotes.handler("fold", h.ctx);
			expect(h.render().join(" ")).toContain(hint);
		}
	});

	it("alt+shift+letter bindings warn only where pi-tui cannot match them", async () => {
		process.env.PI_QUOTE_KEY_MANAGE = "alt+shift+e";
		expect(deadAltShiftKeys("1.8.0")).toEqual(["manage: alt+shift+e"]);
		expect(deadAltShiftKeys("1.10.0")).toEqual([]);

		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		const warning = h.notes.find(([type]) => type === "warning")?.[1] ?? "";
		expect(warning).not.toContain("dead"); // devDeps pin pi-tui 1.10.0
	});
});

describe("extension factory", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each(["same", "removed", "reordered", "edited"])("keeps one draft across installations (%s)", async scenario => {
		const { discoverAndLoadExtensions, ExtensionRunner, SessionManager } = await import("@earendil-works/pi-coding-agent");
		const cwd = mkdtempSync(join(tmpdir(), "quote-copies-"));
		try {
			const paths = ["local.ts", "installed.ts"].map(name => join(cwd, name));
			for (const file of paths) copyFileSync(join(__dirname, "../quote-blocks.ts"), file);
			const manager = SessionManager.inMemory(cwd);
			let draft = "";
			let selection = "alpha";
			const renderer = {
				mode: "fullscreen",
				getActiveSelectionText: () => selection,
				clearTextSelection: () => { selection = ""; },
				hasOverlay: () => false,
				requestRender() {},
			};
			async function start(reason: "startup" | "reload", active = paths) {
				const { errors, extensions, runtime } = await discoverAndLoadExtensions(active, cwd, cwd);
				expect(errors).toEqual([]);
				expect(extensions).toHaveLength(active.length);
				let widget: { render(width: number): string[] };
				const runner = new ExtensionRunner(extensions, runtime, cwd, manager, {} as ModelRegistry);
				runner.setUIContext({
					getEditorText: () => draft,
					pasteToEditor: (text: string) => { draft += text; },
					setWidget: (key: string, factory: unknown) => {
						if (typeof factory !== "function") return;
						const instance = factory(renderer);
						if (!key.endsWith(":bridge")) widget = instance;
					},
					editor: async () => "edited",
					notify() {},
				} as unknown as ExtensionUIContext, "tui");
				await runner.emit({ type: "session_start", reason });
				const shortcuts = runner.getShortcuts({});
				const press = () => shortcuts.get(SHORTCUT)!.handler(runner.createContext());
				return { runner, press, cards: () => widget.render(80).join("\n") };
			}
			const first = await start("startup");
			await first.press();
			expect(draft).toBe("[Q1]");
			await first.runner.emit({ type: "session_shutdown", reason: "reload" });
			const single = scenario === "removed" || scenario === "reordered";
			let current = await start("reload", single ? [paths[0]] : paths);
			let expected = "> alpha\n\n> bravo";
			if (scenario === "reordered") {
				draft = "";
				expect(await current.runner.emitInput("plain", undefined, "interactive")).toMatchObject({ action: "continue" });
				selection = "bravo";
				await current.press();
				await current.runner.emit({ type: "session_shutdown", reason: "reload" });
				current = await start("reload", [...paths].reverse());
				expect(current.cards()).toContain("bravo");
				expected = "> bravo";
			} else {
				selection = "bravo";
				await current.press();
				expect(draft).toBe("[Q1][Q2]");
				if (scenario === "edited") {
					expect(current.cards()).toContain("alpha");
					const edit = current.runner.getCommand("quotes:1")!;
					await edit.handler("edit Q1", current.runner.createCommandContext());
					expect(current.cards()).toContain("edited");
					expected = "> edited\n\n> bravo";
				}
			}
			expect(await current.runner.emitInput(draft, undefined, "interactive"))
				.toMatchObject({ action: "transform", text: expected });
			await current.runner.emit({ type: "session_shutdown", reason: "quit" });
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	}, 15_000);

	it("leaves literal markers alone when adding a block", async () => {
		const h = harness();
		h.draft = "about [Q1] and [Q2] ";
		await h.events.session_start({ reason: "startup" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "alpha" }] } }];
		await h.commands.quote.handler("", h.ctx);
		expect(h.draft).toBe("about [Q1] and [Q2] [Q3]");
		expect(await h.events.input({ text: h.draft })).toMatchObject({
			action: "transform", text: "about [Q1] and [Q2] \n\n> alpha",
		});
	});

	it("keeps identically numbered blocks private across sessions and reload", async () => {
		const a = harness(), b = harness();
		for (const [h, text] of [[a, "alpha"], [b, "bravo"]] as const) {
			await h.events.session_start({ reason: "startup" }, h.ctx);
			h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text }] } }];
			await h.commands.quote.handler("", h.ctx);
			expect(h.draft).toBe("[Q1]");
		}
		await a.events.session_shutdown({ reason: "reload" }, a.ctx);
		// A late input in the old runtime must not consume the reload handoff.
		expect(await a.events.input({ text: a.draft })).toEqual({ action: "continue" });
		vi.resetModules();
		const { default: reloaded } = await vi.importActual<typeof import("../quote-blocks")>("../quote-blocks");
		const restored = harness(reloaded);
		restored.ctx.sessionManager = a.ctx.sessionManager;
		restored.draft = a.draft;
		await restored.events.session_start({ reason: "reload" }, restored.ctx);
		const duplicate = harness();
		duplicate.ctx.sessionManager = a.ctx.sessionManager;
		duplicate.draft = a.draft;
		await duplicate.events.session_start({ reason: "reload" }, duplicate.ctx);
		expect(await duplicate.events.input({ text: a.draft })).toEqual({ action: "continue" });
		expect(await restored.events.input({ text: restored.draft })).toEqual({ action: "transform", text: "> alpha" });
		await restored.events.session_shutdown({ reason: "quit" }, restored.ctx);
		expect(await b.events.input({ text: b.draft })).toEqual({ action: "transform", text: "> bravo" });
	});

	it.each(["changed draft", "new message"])("forgets an abandoned reload after a %s", async change => {
		const first = harness(), later = harness();
		await first.events.session_start({ reason: "startup" }, first.ctx);
		first.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "discarded" }] } }];
		await first.commands.quote.handler("", first.ctx);
		await first.events.session_shutdown({ reason: "reload" }, first.ctx);
		// No copy was loaded while the user replaced the draft or sent a message.
		later.ctx.sessionManager = first.ctx.sessionManager;
		later.draft = change === "changed draft" ? "literal [Q1]" : "[Q1]";
		if (change === "new message") first.branch = [{ type: "message", id: "next", message: { role: "user" } }];
		await later.events.session_start({ reason: "reload" }, later.ctx);
		expect(later.render()).toEqual([]);
		expect(await later.events.input({ text: later.draft })).toEqual({ action: "continue" });
	});

	it.each(["edit", "remove", "insert", "clear"] as const)("ignores a pending %s when another copy replaces Q1 with identical text", async action => {
		const a = harness(), b = harness();
		const start = { reason: "startup" };
		await a.events.session_start(start, a.ctx);
		await b.events.session_start(start, a.ctx);
		a.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "initial" }] } }];
		await a.commands.quote.handler("", a.ctx);

		let resume!: (value: string) => void;
		const result = new Promise<string>(resolve => { resume = resolve; });
		let pending: Promise<void>;
		if (action === "edit") {
			Object.defineProperty(a.ctx.ui, "editor", { value: () => result });
			pending = a.commands.quotes.handler("edit Q1", a.ctx);
		} else {
			a.customMode = "select-fallback";
			a.ctx.ui.select = title => {
				if (action === "insert") return title === "Quote blocks" ? Promise.resolve("Q1 · 1 lines · initial") : result;
				return title === "Quote blocks" ? result : Promise.resolve("remove block");
			};
			pending = a.shortcuts["alt+e"].handler(a.ctx);
			if (action === "insert") await Promise.resolve(); // reach the second menu
		}

		await b.commands.quotes.handler("remove Q1", a.ctx);
		await b.commands.quote.handler("", a.ctx);
		const notes = a.notes.length;
		const replies = {
			edit: "late", remove: "Q1 · 1 lines · initial",
			insert: "insert [Q1] at cursor", clear: "── clear all blocks ──",
		};
		resume(replies[action]);
		await pending;
		expect(a.notes).toHaveLength(notes);
		expect(a.draft).toBe("[Q1]");
		expect(await b.events.input({ text: a.draft })).toMatchObject({ text: "> initial" });
	});

	it("leaves the draft intact when another block arrives after clear was confirmed", async () => {
		const h = harness();
		await h.events.session_start({ reason: "startup" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "initial" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.customKeys.push("tui.select.down", "tui.select.confirm", "tui.select.up", "tui.select.confirm");
		const clear = h.shortcuts["alt+e"].handler(h.ctx);
		await h.commands.quote.handler("", h.ctx);
		await clear;
		expect(h.draft).toBe("[Q1][Q2]");
		expect(h.lastNote()).not.toContain("removed");
	});

	it("keeps an edit valid when a different block is added", async () => {
		const h = harness();
		await h.events.session_start({ reason: "startup" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "initial" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.editorNext = "updated";
		const edit = h.commands.quotes.handler("edit Q1", h.ctx);
		await h.commands.quote.handler("", h.ctx);
		await edit;
		expect(h.render().join(" ")).toContain("updated");
		expect(h.draft).toContain("[Q2]");
	});

	it("closes pending edits and widgets across copies at the first shutdown", async () => {
		const a = harness(), b = harness(), restored = harness();
		const start = { reason: "startup" };
		await a.events.session_start(start, a.ctx);
		await b.events.session_start(start, a.ctx);
		a.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "initial" }] } }];
		await b.commands.quote.handler("", a.ctx);
		const widget = a.widget();
		expect(widget.render(80).join(" ")).toContain("initial");
		a.editorNext = "late";
		const pending = b.commands.quotes.handler("edit Q1", a.ctx);
		// Pi awaits each extension's shutdown in sequence.
		await a.events.session_shutdown({ reason: "reload" }, a.ctx);
		await pending;
		expect(a.notes.some(([, note]) => note.includes("updated"))).toBe(false);
		expect(widget.render(80)).toEqual([]);
		expect(await b.events.input({ text: a.draft })).toEqual({ action: "continue" });
		await b.events.session_shutdown({ reason: "reload" }, a.ctx);
		await restored.events.session_start({ reason: "reload" }, a.ctx);
		expect(await restored.events.input({ text: a.draft })).toMatchObject({ text: "> initial" });
	});

	it("reads the current renderer even when another session cached a selection", async () => {
		for (const text of ["first screen", "second screen"]) {
			const h = harness();
			const renderer = {
				mode: "fullscreen", getActiveSelectionText: () => text, hasOverlay: () => false,
				clearTextSelection: vi.fn(), requestRender: vi.fn(),
			};
			h.ctx.ui.setWidget = (name, content) => {
				if (name.endsWith(":bridge") && typeof content === "function") content(renderer);
			};
			await h.events.session_start({ reason: "startup" }, h.ctx);
			await h.shortcuts[SHORTCUT].handler(h.ctx);
			expect(renderer.clearTextSelection).toHaveBeenCalledOnce();
			expect(await h.events.input({ text: h.draft })).toEqual({ action: "transform", text: "> " + text });
		}
	});

	it("ignores an editor result that arrives after shutdown and hands off a draft only once", async () => {
		const h = harness();
		await h.events.session_start({ reason: "startup" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "original" }] } }];
		await h.commands.quote.handler("", h.ctx);
		await h.events.session_start({ reason: "startup" }, h.ctx);
		h.editorNext = "stale edit";
		const editing = h.commands.quotes.handler("edit Q1", h.ctx);
		await h.events.session_shutdown({ reason: "reload" }, h.ctx);
		await editing;
		expect(h.editorCalls).toHaveLength(1);
		await h.events.session_start({ reason: "reload" }, h.ctx);
		expect(await h.events.input({ text: h.draft })).toEqual({ action: "transform", text: "> original" });
		await h.events.session_shutdown({ reason: "quit" }, h.ctx);
		await h.events.session_start({ reason: "new" }, h.ctx);
		expect(await h.events.input({ text: "[Q1]" })).toEqual({ action: "continue" });
	});

	it("discards old dialogs and widgets when the same context starts a new session", async () => {
		const h = harness();
		await h.events.session_start({ reason: "startup" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "old" }] } }];
		await h.commands.quote.handler("", h.ctx);
		const previous = h.widget();
		h.customMode = "select-fallback";
		h.selectQueue.push("Q1 · 1 lines · old", "remove block");
		const picking = h.shortcuts["alt+e"].handler(h.ctx);
		const closed = h.events.session_shutdown({ reason: "new" }, h.ctx);
		h.draft = "";
		await h.events.session_start({ reason: "new" }, h.ctx);
		await Promise.all([closed, picking]);
		expect(h.selectCalls).toHaveLength(1);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "new" }] } }];
		await h.commands.quote.handler("", h.ctx);
		expect(previous.render(80)).toEqual([]);
		expect(await h.events.input({ text: h.draft })).toEqual({ action: "transform", text: "> new" });
	});

	it.each(["switch", "first copy"])("drops clipboard text after shutdown (%s)", async scenario => {
		vi.stubEnv("PI_QUOTE_CLIPBOARD", "1");
		vi.resetModules();
		const { promisify } = await import("node:util");
		let resolve!: (value: { stdout: string }) => void;
		const clipboard = new Promise<{ stdout: string }>(done => { resolve = done; });
		const read = vi.fn(() => clipboard);
		vi.doMock("node:child_process", async importOriginal => ({
			...await importOriginal<typeof import("node:child_process")>(),
			execFile: Object.assign(vi.fn(), { [promisify.custom]: read }),
		}));
		try {
			const { default: register } = await vi.importActual<typeof import("../quote-blocks")>("../quote-blocks");
			const h = harness(register), first = harness(register);
			const start = { reason: "startup" };
			if (scenario === "first copy") await first.events.session_start(start, h.ctx);
			await h.events.session_start(start, h.ctx);
			const quoting = h.shortcuts[SHORTCUT].handler(h.ctx);
			expect(read).toHaveBeenCalledOnce();
			if (scenario === "first copy") {
				await first.events.session_shutdown({ reason: "reload" }, h.ctx);
			} else {
				await h.events.session_shutdown({ reason: "new" }, h.ctx);
				await h.events.session_start({ reason: "new" }, h.ctx);
			}
			resolve({ stdout: "old clipboard" });
			await quoting;
			expect(h.draft).toBe("");
			expect(h.notes).toEqual([]);
		} finally {
			vi.doUnmock("node:child_process");
			vi.resetModules();
		}
	});

	it("does not resurrect a deleted block when its editor returns", async () => {
		const h = harness();
		await h.events.session_start({ reason: "startup" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "older" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.editorNext = "late edit";
		const editing = h.commands.quotes.handler("edit Q1", h.ctx);
		await h.commands.quotes.handler("remove Q1", h.ctx);
		await editing;
		expect(await h.events.input({ text: "[Q1]" })).toEqual({ action: "continue" });
	});

	it("fold binding: alt+h parses everywhere and is free of pi built-ins; alt+shift+q matches under Kitty CSI-u", () => {
		// Snapshot of pi 1.4.0 default alt+* keys (KEYBINDINGS: TUI editor
		// readline-style keys + app actions + Windows variants), re-verified for
		// 1.7.0, 1.8.0 and 1.10.0 (keybindings.js).
		// Re-verify again when TESTED_PI_VERSIONS gains a version.
		const builtinAltKeys = [
			"alt+b", "alt+backspace", "alt+d", "alt+delete", "alt+down", "alt+enter",
			"alt+f", "alt+left", "alt+right", "alt+up", "alt+y",
			"alt+q", "alt+p", "alt+v", "alt+z", // Windows/WSL variants
		];
		expect(builtinAltKeys).toContain("alt+f"); // the collision that moved the default
		expect(builtinAltKeys).not.toContain("alt+h");
		expect(builtinAltKeys).not.toContain("alt+e");
		expect(builtinAltKeys).not.toContain("alt+r");
		expect(matchesKey("\x1bh", "alt+h")).toBe(true);
		// pi-tui before 1.10.0 collapsed the Kitty CSI-u shifted letter onto the
		// base key and matched alt+q (quote selection!), not alt+shift+q; 1.10.0
		// matches the CSI-u form directly. Legacy ESC+uppercase still matches nothing.
		expect(matchesKey("\x1bQ", "alt+shift+q")).toBe(false);
		expect(matchesKey("\x1b[113;4u", "alt+shift+q")).toBe(true);
		expect(matchesKey("\x1b[113:81;4u", "alt+shift+q")).toBe(true);
		expect(matchesKey("\x1b[113;4u", "alt+q")).toBe(false);
		expect(matchesKey("\x1b[113:81;3u", "alt+shift+q")).toBe(false);
		expect(matchesKey("\x1b[113;3u", "alt+shift+q")).toBe(false);
		expect(matchesKey("\x1b[81;3u", "alt+shift+q")).toBe(false);
		expect(matchesKey("\x1b[113:81;3u", "alt+q")).toBe(true); // alt-only still matches
	});

	it("registers shortcuts, commands, and lifecycle events", () => {
		const h = harness();
		expect(Object.keys(h.shortcuts).sort()).toEqual(["alt+e", "alt+h", SHORTCUT]);
		expect(Object.keys(h.commands)).toEqual(
			expect.arrayContaining(["quote", "quotes"]),
		);
		expect(Object.keys(h.commands)).not.toContain("quote-selection");
		expect(Object.keys(h.events)).toEqual(
			expect.arrayContaining(["input", "session_start", "session_shutdown"]),
		);
	});

	it("/quote quotes the last assistant reply and inserts a marker", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [
			{ type: "message", message: { role: "user", content: [{ type: "text", text: "hi" }] } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "first" }] } },
			{
				type: "message",
				message: {
					role: "assistant",
					content: [
						{ type: "thinking", thinking: "internal" },
						{ type: "text", text: "second L1\nL2" },
					],
				},
			},
		];
		await h.commands.quote.handler("", h.ctx);
		expect(h.draft).toBe("[Q1]");
		expect(h.lastNote()).toContain("Q1");
		expect(h.lastNote()).toContain("reply -1");

		await h.commands.quote.handler("2", h.ctx);
		expect(h.draft).toBe("[Q1][Q2]");
	});

	it("/quote rejects out-of-range indices with a helpful message", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "only" }] } }];
		await h.commands.quote.handler("5", h.ctx);
		expect(h.lastNote()).toContain("Only 1 assistant message");
		expect(h.draft).toBe("");
	});

	it("/quotes remove deletes the block and strips its marker only", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "one" }] } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "two" }] } },
		];
		await h.commands.quote.handler("2", h.ctx); // Q1 = "one"
		await h.commands.quote.handler("", h.ctx); // Q2 = "two"
		h.draft = "keep  double  spacing [Q1] and [Q2] done";
		await h.commands.quotes.handler("remove q2", h.ctx);
		expect(h.draft).toBe("keep  double  spacing [Q1] and done");
		expect(h.lastNote()).toBe("Block Q2 removed");
	});

	it("/quotes edit updates block text; emptied text removes the block", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "original" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.draft = "[Q1] question";

		h.editorNext = "trimmed";
		await h.commands.quotes.handler("edit 1", h.ctx);
		expect(h.editorCalls[0]?.[0]).toContain("Q1");
		expect(h.lastNote()).toContain("updated");
		expect(h.render().some((line) => line.includes("trimmed"))).toBe(true);

		h.editorNext = ""; // emptied → remove
		await h.commands.quotes.handler("edit q1", h.ctx);
		expect(h.lastNote()).toContain("removed");
	});

	it("/quotes preview shows the expanded submit text without consuming blocks", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "quoted" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.draft = "about [Q1]";

		h.editorNext = undefined; // dialog cancelled → returns undefined
		await h.commands.quotes.handler("preview", h.ctx);
		expect(h.editorCalls[0]?.[1]).toContain("> quoted");
		// block still alive: preview must not consume it
		const result = (await h.events.input({ source: "prompt", text: h.draft })) as {
			action: string;
			text: string;
		};
		expect(result.action).toBe("transform");
		expect(result.text).toContain("> quoted");
	});

	it("input transform expands markers and drops unreferenced blocks", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "alpha" }] } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "beta" }] } },
		];
		await h.commands.quote.handler("2", h.ctx); // Q1 = alpha
		await h.commands.quote.handler("", h.ctx); // Q2 = beta
		h.draft = "only [Q1] here";

		const result = (await h.events.input({ source: "prompt", text: h.draft })) as {
			action: string;
			text: string;
		};
		expect(result.action).toBe("transform");
		expect(result.text).toBe("only \n\n> alpha\n\n here");
		expect(h.render()).toEqual([]); // Q2 dropped, widget empty
	});

	it("input without blocks continues unchanged", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		const result = (await h.events.input({ source: "prompt", text: "plain" })) as { action: string };
		expect(result.action).toBe("continue");
	});

	it("widget renders cards in draft anchor order", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "aaa" }] } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "bbb" }] } },
		];
		await h.commands.quote.handler("2", h.ctx); // Q1 = aaa
		await h.commands.quote.handler("", h.ctx); // Q2 = bbb
		h.draft = "later [Q2] first, then [Q1]";

		const headers = h.render().filter((line) => line.startsWith("❝"));
		expect(headers[0]).toContain("Q2");
		expect(headers[1]).toContain("Q1");
	});

	it("bare /quotes opens the Alt+E manager (menu-discoverable path)", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "one" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.draft = "about [Q1]";
		h.customKeys.push("tui.select.cancel");
		await h.commands.quotes.handler("", h.ctx);
		expect(h.selectCalls).toHaveLength(0); // picker is the custom component
		expect(h.customRenderLines.join("\n")).toContain("Q1");
		expect(h.customRenderLines.join("\n")).toContain("clear all blocks");
		expect(h.draft).toBe("about [Q1]"); // untouched
	});

	it("Alt+E picker previews the full multi-line content of the highlighted block", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "first line here" }] } },
			{
				type: "message",
				message: { role: "assistant", content: [{ type: "text", text: "L1\nL2\nL3" }] },
			},
		];
		await h.commands.quote.handler("2", h.ctx); // Q1 = single line
		await h.commands.quote.handler("", h.ctx); // Q2 = three lines, highlighted after ↓
		h.customKeys.push("tui.select.down", "tui.select.cancel");
		await h.shortcuts["alt+e"].handler(h.ctx);
		const preview = h.customRenderLines.join("\n");
		expect(preview).toContain("L1");
		expect(preview).toContain("L2");
		expect(preview).toContain("L3"); // every line visible, not just the first
	});

	it("picker falls back to ctx.ui.select when ctx.ui.custom is unavailable", async () => {
		const h = harness();
		h.customMode = "select-fallback";
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "solo" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.selectQueue.push("Q1 · 1 lines · solo", undefined); // pick block, cancel action menu
		await h.shortcuts["alt+e"].handler(h.ctx);
		expect(h.customCalls).toBe(0);
		expect(h.selectCalls).toHaveLength(2); // picker + action menu
		expect(h.selectCalls[0]?.[1]).toContain("── clear all blocks ──");
	});

	it("picker window keeps a fixed height regardless of quote length", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "short" }] } }];
		await h.commands.quote.handler("", h.ctx);

		h.customKeys.push("tui.select.cancel");
		await h.shortcuts["alt+e"].handler(h.ctx);
		const shortRows = h.customRenderLines.length;

		// same block, now 8 lines long — window must not grow
		h.editorNext = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight";
		await h.commands.quotes.handler("edit q1", h.ctx);
		h.customKeys.push("tui.select.cancel");
		await h.shortcuts["alt+e"].handler(h.ctx);

		expect(h.customRenderLines.length).toBe(shortRows);
		const preview = h.customRenderLines.join("\n");
		expect(preview).toContain("five"); // first 5 source lines fit
		expect(preview).toContain("+3 more lines"); // 8 - 5 shown
		expect(preview).not.toContain("seven"); // beyond the budget
	});

	it("pick-view hotkeys: r removes, i re-inserts, e edits without the action view", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "one" }] } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "two" }] } },
		];
		await h.commands.quote.handler("2", h.ctx); // Q1 = one
		await h.commands.quote.handler("", h.ctx); // Q2 = two
		h.draft = "a [Q1] b [Q2] c";

		h.customKeys.push("tui.select.down", "r"); // highlight Q2, remove it
		await h.shortcuts["alt+e"].handler(h.ctx);
		expect(h.draft).toBe("a [Q1] b c");
		expect(h.lastNote()).toBe("Block Q2 removed");
		expect(h.selectCalls).toHaveLength(0);

		h.draft = "text";
		h.customKeys.push("i"); // highlight Q1 (first row), insert its marker
		await h.shortcuts["alt+e"].handler(h.ctx);
		expect(h.draft).toBe("text[Q1]");
		expect(h.lastNote()).toBe("Inserted [Q1]");

		h.editorNext = "edited";
		h.customKeys.push("e"); // edit Q1 directly
		await h.shortcuts["alt+e"].handler(h.ctx);
		expect(h.editorCalls.at(-1)?.[1]).toBe("one");
		expect(h.lastNote()).toContain("updated");
	});

	it("letters are inert on the clear-all row", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "only" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.draft = "[Q1] x";
		h.customKeys.push("tui.select.down", "r"); // clear-all row + r
		await h.shortcuts["alt+e"].handler(h.ctx);
		expect(h.draft).toBe("[Q1] x"); // nothing happened
		expect(h.lastNote()).not.toContain("removed");
	});

	it("window rows align: every rendered line has the same width", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "align me" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.customKeys.push("tui.select.cancel");
		await h.shortcuts["alt+e"].handler(h.ctx);
		const lengths = new Set(h.customRenderLines.map((line) => line.length));
		expect(lengths.size).toBe(1); // borders included — off-by-one fixed
	});

	it("Alt+E edits a block mid-composition without touching the draft", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "original" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.draft = "typing about [Q1] right now";

		h.customKeys.push("tui.select.confirm", "tui.select.confirm"); // pick Q1 → edit text (index 0)
		h.editorNext = "revised text";
		await h.shortcuts["alt+e"].handler(h.ctx);

		expect(h.draft).toBe("typing about [Q1] right now"); // dialogs never touch the draft
		expect(h.lastNote()).toContain("updated");
		expect(h.render().some((line) => line.includes("revised text"))).toBe(true);
	});

	it("Alt+E clear-all sentinel strips every marker", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "one" }] } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "two" }] } },
		];
		await h.commands.quote.handler("2", h.ctx);
		await h.commands.quote.handler("", h.ctx);
		h.draft = "keep  spacing [Q1] and [Q2] done";

		h.customKeys.push(
			"tui.select.down", // Q1 → Q2
			"tui.select.down", // Q2 → clear all
			"tui.select.confirm", // → confirm view (defaults to "no")
			"tui.select.up", // no → yes
			"tui.select.confirm", // clear
		);
		await h.shortcuts["alt+e"].handler(h.ctx);

		expect(h.draft).toBe("keep  spacing and done");
		expect(h.lastNote()).toBe("All quote blocks removed");
		expect(h.render()).toEqual([]);
	});

	it("Alt+E re-insert action puts the marker at the cursor", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "one" }] } }];
		await h.commands.quote.handler("", h.ctx);
		h.draft = "text without marker";

		h.customKeys.push(
			"tui.select.confirm", // pick Q1
			"tui.select.down", // edit → remove
			"tui.select.down", // remove → insert
			"tui.select.confirm", // insert [Q1] at cursor
		);
		await h.shortcuts["alt+e"].handler(h.ctx);

		expect(h.draft).toBe("text without marker[Q1]");
	});

	it("deleting a marker from the draft prunes its card", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "aaa" }] } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "bbb" }] } },
		];
		await h.commands.quote.handler("2", h.ctx);
		await h.commands.quote.handler("", h.ctx);
		h.draft = "only [Q1]";
		const lines = h.render();
		expect(lines.filter((line) => line.startsWith("❝"))).toHaveLength(1);
		expect(lines[0]).toContain("Q1");
	});
});

describe("empty draft: manual clear vs submit", () => {
	async function withBlock() {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "alpha line" }] } }];
		await h.commands.quote.handler("", h.ctx);
		return h;
	}

	it("drops the card as soon as the prompt is cleared", async () => {
		const h = await withBlock();
		expect(h.render().length).toBeGreaterThan(0);

		h.draft = ""; // ctrl+c clears the prompt
		expect(h.render()).toEqual([]); // no grace period, no timer
	});

	it("still expands a submit that arrives after the cleared frame, however late", async () => {
		const h = await withBlock();
		h.draft = "[Q1] question";
		expect(h.render().length).toBeGreaterThan(0);

		h.draft = ""; // the TUI clears the editor before the input event
		expect(h.render()).toEqual([]); // the card is already gone

		// Deliberately no timer: the blocks are held until this event, whenever it lands.
		const result = (await h.events.input({ text: "[Q1] question", source: "user" }, h.ctx)) as {
			action: string;
			text: string;
		};
		expect(result.action).toBe("transform");
		expect(result.text).toContain("> alpha line");
		expect(h.render()).toEqual([]);
	});

	it("does not resurrect a held block for a marker the user types afterwards", async () => {
		const h = await withBlock();
		expect(h.render().length).toBeGreaterThan(0);

		h.draft = ""; // ctrl+c: held for a possible submit
		expect(h.render()).toEqual([]);

		h.draft = "why does [Q1] expand?"; // the user writes about the syntax
		// pi renders the widget on every keystroke (verified on 1.8.0), which is what
		// drops the hold; without a render in between the hold would still match.
		h.render();

		const result = (await h.events.input({ text: "why does [Q1] expand?", source: "user" }, h.ctx)) as {
			action: string;
		};
		expect(result.action).toBe("continue"); // sent exactly as typed
	});

	it("drops the held blocks when the submit does not reference them", async () => {
		const h = await withBlock();
		h.draft = "";
		h.render();

		const result = (await h.events.input({ text: "unrelated question", source: "user" }, h.ctx)) as { action: string };
		expect(result.action).toBe("continue");
		h.draft = "[Q1] stale marker";
		expect(h.render()).toEqual([]); // nothing was held over for a later submit
	});
});

describe("/quotes listing outside the TUI", () => {
	it("lists the blocks and leaves them alone (RPC reads an empty editor)", async () => {
		const h = harness();
		await h.events.session_start({ type: "session_start" }, h.ctx);
		h.branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "alpha line" }] } }];
		await h.commands.quote.handler("", h.ctx);
		expect(h.render().length).toBeGreaterThan(0);

		const ctx = h.ctx as unknown as { mode: string };
		ctx.mode = "rpc"; // no TUI: getEditorText() is "" every time
		await h.commands.quotes.handler("", h.ctx);
		expect(h.lastNote()).toContain("Q1 · 1 lines · alpha line");

		ctx.mode = "tui";
		expect(h.render().length).toBeGreaterThan(0); // the listing did not consume it
	});
});
