import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import artifacts from "../artifacts.ts";

const copy = vi.hoisted(() => vi.fn());
vi.mock("@earendil-works/pi-coding-agent", () => ({ copyToClipboard: copy }));

// Use only public hooks and simulate the order of Pi's callbacks.
function load() {
	const on = vi.fn();
	const registerCommand = vi.fn();
	const registerMarkdownTransformer = vi.fn();
	const registerEntryRenderer = vi.fn();
	const appendEntry = vi.fn();
	const events = { on: vi.fn(() => vi.fn()), emit: vi.fn() };
	artifacts({ on, registerCommand, registerMarkdownTransformer, registerEntryRenderer, events, appendEntry } as unknown as ExtensionAPI);
	const hook = (name: string) => on.mock.calls.find(([key]) => key === name)![1];
	return {
		start: hook("session_start"),
		next: hook("turn_start"),
		finish: hook("agent_end"),
		appendEntry, events,
		begin() {
			hook("message_start")({ message }, { mode: "tui" });
			return registerMarkdownTransformer.mock.calls.at(-1)![0];
		},
		messageEnd: hook("message_end"),
		before: hook("before_agent_start"),
		end: hook("turn_end"),
		transform: registerMarkdownTransformer.mock.calls[0],
		command: registerCommand.mock.calls[0][1].handler,
		renderers: registerEntryRenderer.mock.calls.map(([name]) => name),
		render: registerEntryRenderer.mock.calls.find(([name]) => name === "pi-artifacts")![1],
	};
}
const file = join(tmpdir(), "one.mp4");
const text = 'Ready\n:artifact[Demo]{path="' + file + '"}';
const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] };
const turn = { message, outcome: "completed", toolResults: [], entries: [] };
const ui = { mode: "tui", cwd: tmpdir(), sessionManager: { getLeafId: () => null } };

it("injects one TUI rule without replacing other sections or exposing it to print mode", () => {
	const { before, transform } = load();
	const sections = { other: "keep" };
	const event = { systemPromptOptions: { sections } };
	before(event, { mode: "print" });
	expect(sections).toEqual({ other: "keep" });
	before(event, ui);
	before(event, ui);
	expect(sections).toEqual({ other: "keep", pi_artifacts: expect.stringContaining(":artifact[") });
	expect(transform[1].messageTypes).toEqual(["assistant"]);
	expect(transform[0](text, { isStreaming: false })).toBe("Ready");
});

it("asks for end products, using purpose rather than a file extension allowlist", () => {
	const { before, end } = load();
	const sections: Record<string, string> = {};
	before({ systemPromptOptions: { sections } }, ui);
	const rule = sections.pi_artifacts;
	expect(rule).toContain("deliverables");
	expect(rule).toContain("routine code edits");
	expect(rule).toContain("script");
	expect(rule).toContain("reports");
	expect(rule).toContain("HTML");
	expect(rule).not.toMatch(/git|diff|changes card/i);

	const script = join(tmpdir(), "convert.py"), preview = join(tmpdir(), "preview.html");
	const content = [{ type: "text", text: [
		"See the source at " + join(tmpdir(), "helpers.py") + ".",
		"[Template](" + pathToFileURL(join(tmpdir(), "template.html")).href + ")",
		':artifact[Standalone converter]{path="' + script + '"}',
		':artifact[Weekly report]{path="' + preview + '"}',
	].join("\n") }];
	expect(end({ ...turn, message: { ...message, content } }, ui).entries[0].data).toEqual([
		{ path: script, label: "Standalone converter" }, { path: preview, label: "Weekly report" },
	]);
});

it("registers only the delivery card and never consults another extension for status", () => {
	const { before, end, events, renderers } = load();
	before({ systemPromptOptions: { sections: {} } }, ui);
	expect(renderers).toEqual(["pi-artifacts"]);
	expect(end(turn, ui).entries[0].data).toEqual([{ path: file, label: "Demo" }]);
	expect(events.emit).not.toHaveBeenCalled();
});

it("delivers standalone image links without changing the source message or normal links", () => {
	const { end, transform } = load();
	const labels = ["晨雾", "石桥", "湖畔"];
	const ordinary = "[图集](~/album/index.html)";
	const lines = labels.map((label, i) => ":artifact[" + label + "](~/album/" + (i + 1) + ".png)");
	const raw = [ordinary, "", ...lines, "", "完成。"].join("\n");
	const reply = { ...message, content: [{ type: "text", text: raw }] };
	expect(transform[0](raw, { isStreaming: false })).toBe(ordinary + "\n\n完成。");
	expect(end({ ...turn, message: reply }, ui).entries).toEqual([{
		type: "custom", customType: "pi-artifacts",
		data: labels.map((label, i) => ({ label, path: join(homedir(), "album", (i + 1) + ".png") })),
	}]);
	expect(reply.content[0].text).toBe(raw);
});

it("adds one deduplicated card after earlier proposals, leaving the reply intact", () => {
	const { end, render } = load();
	const other = { type: "custom", customType: "other" };
	const event = { ...turn, entries: [other], message: { ...message, content: [...message.content, ...message.content] } };
	const result = end(event, ui);
	expect(result.entries).toEqual([other, {
		type: "custom", customType: "pi-artifacts", data: [{ path: file, label: "Demo" }],
	}]);
	expect(event.entries).toEqual([other]);
	expect(message.content[0].text).toBe(text);
	expect(render({ data: [null] }, {}, {})).toBeUndefined();
});

it("keeps one proposal across two installations and restores a dropped proposal on the same turn", () => {
	const { end, finish, next, appendEntry } = load();
	const event = { ...turn, messageEntryId: "reply" };
	const result = end(event, ui);
	expect(end({ ...event, entries: result.entries }, ui)).toBeUndefined();
	const reply = { type: "message", id: "reply", message };
	const entries: object[] = [reply, { type: "custom", customType: "note" }];
	const ctx = { ...ui, sessionManager: { getBranch: () => entries } };
	end(event, ui);
	next({}, ctx);
	expect(appendEntry).toHaveBeenCalledWith("pi-artifacts", [{ path: file, label: "Demo" }]);
	finish({}, ctx);
	expect(appendEntry).toHaveBeenCalledTimes(1);
	for (const entry of [result.entries[0], { ...reply, id: "next" }]) {
		end(event, ui);
		entries.push(entry);
		finish({}, ctx);
		entries.pop();
	}
	expect(appendEntry).toHaveBeenCalledTimes(1);
});

it("renders a five-file group followed by a closing paragraph and keeps the original message", () => {
	const { end, transform } = load();
	const names = ["咖啡", "計劃", "讀書", "旅行", "運維"];
	const paths = names.map(name => join(tmpdir(), name + ".md"));
	const group = paths.map((path, i) => ':artifact[' + names[i] + ']{path="' + path + '"}').join("\n");
	const reply = "已生成五個檔案。\n\n" + group + "\n\n可直接拿去做測試。";
	const content = [{ type: "text", text: reply }];
	const result = end({ ...turn, message: { ...message, content } }, ui);
	expect(result?.entries[0].data).toEqual(paths.map((path, i) => ({ path, label: names[i] })));
	expect(transform[0](reply, { isStreaming: false })).toBe("已生成五個檔案。\n\n可直接拿去做測試。");
	expect(content[0].text).toBe(reply);
});

it("recovers missed deliveries from completed replies in the active branch without changing history", async () => {
	const { command } = load();
	const reply = { ...message, content: [{ type: "text", text: text + "\n\nNote" }] };
	const other = { ...reply, content: [{ type: "text", text: text.replace("one.mp4", "other.mp4") }] };
	const branch = [
		{ type: "message", message: reply },
		{ type: "message", message: { ...other, stopReason: "aborted" } },
		{ type: "message", message: { ...other, role: "user" } },
	];
	const select = vi.fn().mockResolvedValue(undefined);
	const notify = vi.fn();
	await command("", { mode: "tui", sessionManager: { getBranch: () => branch }, ui: { select, notify } });
	expect(select).toHaveBeenCalledWith(expect.stringContaining("one.mp4"), ["Open file", "Open folder", "Copy path"]);
	expect(branch).toHaveLength(3);
});

it("does not hide an interrupted or non-final reply, including before it gets an entry id", () => {
	const { start, messageEnd, transform } = load();
	let leaf = "";
	const branch = new Map<string, object>();
	start({}, { mode: "tui", ui: { setWidget: vi.fn() }, sessionManager: {
		getEntry: (id: string) => branch.get(id), getLeafId: () => leaf, getBranch: () => [...branch.values()],
	} });
	for (const stopReason of ["aborted", "error", "length", "toolUse"]) {
		const msg = { ...message, stopReason };
		messageEnd({ message: msg });
		expect(transform[0](text, { isStreaming: false })).toContain("one.mp4");
		leaf = stopReason;
		branch.set(leaf, { type: "message", id: leaf, message: msg });
		expect(transform[0](text, { isStreaming: false, messageId: leaf })).toContain("one.mp4");
	}
	messageEnd({ message });
	expect(transform[0](text, { isStreaming: false })).toBe("Ready");
});

it("falls back to a file link only on branches missing the saved card", () => {
	const { start, transform } = load();
	const special = join(tmpdir(), "手冊 [1]#(定稿)%.md");
	const reply = 'Intro\n:artifact{path="' + special + '"}\nClosing note';
	const entry = { type: "message", message: { ...message, content: [{ type: "text", text: reply }] }, id: "reply" };
	const card = { type: "custom", id: "card", customType: "pi-artifacts", data: [{ path: special, label: "" }] };
	let branch: object[] = [entry];
	const manager = {
		getEntry: () => entry, getBranch: () => branch, getLeafId: () => branch.length === 1 ? "reply" : "card",
	};
	start({}, { mode: "tui", ui: { setWidget: vi.fn() }, sessionManager: manager });
	const render = () => transform[0](reply, { isStreaming: false, messageId: "reply" });
	expect(render()).toContain(pathToFileURL(special).href);
	expect(render()).not.toContain(":artifact");
	expect(render()).toMatch(/^Intro\n\n- \[.*\n\nClosing note$/);
	branch = [entry, { type: "custom", customType: "summary" }, card];
	expect(render()).toBe("Intro\nClosing note");
	branch = [entry];
	expect(render()).toContain(pathToFileURL(special).href);
});

it("keeps saved paths authoritative after a home directory change", async () => {
	const { command } = load();
	const original = { ...message, content: [{ type: "text", text: ':artifact{path="~/demo.txt"}' }] };
	const branch = [
		{ type: "message", id: "reply", message: original },
		{ type: "custom", customType: "pi-artifacts", data: [{ path: file, label: "Demo" }] },
	];
	const select = vi.fn().mockResolvedValue(undefined);
	await command("", { mode: "tui", sessionManager: { getBranch: () => branch }, ui: { select } });
	expect(select).toHaveBeenCalledWith(expect.stringContaining("one.mp4"), ["Open file", "Open folder", "Copy path"]);
});

it("does not deliver an indented example at the very start of an assistant text block", () => {
	const { end, messageEnd, transform } = load();
	const raw = "    " + text.split("\n")[1];
	const msg = { ...message, content: [{ type: "text", text: raw }] };
	messageEnd({ message: msg });
	expect(end({ ...turn, message: msg }, ui)).toBeUndefined();
	expect(transform[0](raw.trim(), { isStreaming: false })).toContain("one.mp4");
});

it("keeps identical live replies isolated across redraws and later tool calls", () => {
	const { begin, messageEnd } = load();
	const render = (stopReason: string) => {
		const transform = begin();
		messageEnd({ message: { ...message, stopReason } });
		return () => transform(text, { isStreaming: false });
	};
	const aborted = render("aborted");
	const success = render("stop");
	expect(aborted()).toContain("one.mp4");
	expect(success()).toBe("Ready");
	const tool = render("toolUse");
	expect(success()).toBe("Ready");
	expect(tool()).toContain("one.mp4");
});

it("keeps an indented example alongside an actual delivery on replay and live", () => {
	const { begin, messageEnd, start, transform } = load();
	const example = "    " + text.split("\n")[1].replace("one.mp4", "example.mp4");
	const content = [{ type: "text", text: example }, { type: "text", text }];
	const reply = { ...message, content };
	const entry = { type: "message", id: "reply", message: reply };
	start({}, { mode: "tui", ui: { setWidget: vi.fn() }, sessionManager: {
		getEntry: () => entry, getBranch: () => [entry], getLeafId: () => entry.id,
	} });
	const live = begin();
	messageEnd({ message: reply });
	expect(live(example.trim(), { isStreaming: false })).toContain("example.mp4");
	expect(live(text, { isStreaming: false })).toBe("Ready");
	const replay = (s: string) => transform[0](s, { isStreaming: false, messageId: entry.id });
	expect(replay(example.trim())).not.toContain("file://");
	expect(replay(text)).toContain(pathToFileURL(file).href);
});

it("rebuilds a partial card in declaration order without duplicate links or rewriting history", async () => {
	const { start, transform, command, render, end } = load();
	const other = join(tmpdir(), "second.pdf");
	const raw = [text, "Next", ':artifact{path="' + other + '"}', "Done"].join("\n\n");
	const reply = { ...message, content: [{ type: "text", text: raw }] };
	const entry = { type: "message", id: "reply", message: reply };
	const card = { type: "custom", customType: "pi-artifacts", id: "card", data: [{ path: other, label: "", status: "modified" }] };
	const branch = [entry, { type: "custom", id: "info", customType: "summary" }, card];
	const manager = { getEntry: () => entry, getBranch: () => branch, getLeafId: () => "card" };
	start({}, { mode: "tui", ui: { setWidget: vi.fn() }, sessionManager: manager });
	const body = transform[0](raw, { isStreaming: false, messageId: entry.id });
	expect(body).toBe("Ready\n\nNext\n\nDone");
	const theme = { fg: (_k: string, s: string) => s, bold: (s: string) => s };
	const panel = render(card, {}, theme).render(80).join("\n");
	expect(panel).toMatch(/Files · 2[\s\S]+one.mp4[\s\S]+MOD +PDF +second.pdf/);
	expect(panel.match(/MOD/g)).toHaveLength(1);
	expect(card.data).toHaveLength(1);
	expect(end({ ...turn, message: reply }, ui).entries[0].data.map((f: { path: string }) => f.path)).toEqual([file, other]);
	const select = vi.fn().mockResolvedValue(undefined);
	await command("", { mode: "tui", sessionManager: manager, ui: { select } });
	expect(select).toHaveBeenCalledWith("Files · newest first", [
		expect.stringContaining("one.mp4"), expect.stringContaining("second.pdf"),
	]);
});

it("recovers a home-relative path when the card confirms the same home", async () => {
	const { command } = load();
	const raw = [':artifact{path="~/one.md"}', ':artifact{path="relative"}', ':artifact{path="~/two.md"}'].join("\n");
	const reply = { ...message, content: [{ type: "text", text: raw }] };
	const branch = [
		{ type: "message", id: "reply", message: reply },
		{ type: "custom", customType: "pi-artifacts", data: [{ path: join(homedir(), "two.md"), label: "" }] },
	];
	const select = vi.fn().mockResolvedValue(undefined);
	await command("", { mode: "tui", sessionManager: { getBranch: () => branch }, ui: { select } });
	expect(select).toHaveBeenCalledWith("Files · newest first", [join("~", "one.md"), join("~", "two.md")]);
});

it("ignores malformed historical text blocks instead of losing later cards", async () => {
	const { command } = load();
	const branch = [
		...[null, undefined, "old", [null, { type: "text", text: 4 }]].map((content, i) =>
			({ type: "message", id: String(i), message: { ...message, content } })),
		{ type: "message", id: "last", message },
		{ type: "custom", customType: "pi-artifacts", data: [{ path: file, label: "" }] },
	];
	const select = vi.fn().mockResolvedValue(undefined);
	await command("", { mode: "tui", sessionManager: { getBranch: () => branch }, ui: { select } });
	expect(select).toHaveBeenCalledWith(expect.stringContaining("one.mp4"), ["Open file", "Open folder", "Copy path"]);
});

it("preserves ambiguous markup when two differently indented blocks trim to the same text", () => {
	const { begin, messageEnd } = load();
	const raw = text.split("\n")[1];
	const live = begin();
	messageEnd({ message: { ...message, content: [
		{ type: "text", text: raw }, { type: "text", text: "    " + raw },
	] } });
	expect(live(raw, { isStreaming: false })).toContain("one.mp4");
});

it("hides repeated valid declarations with harmless differences in surrounding whitespace", () => {
	const { begin, messageEnd } = load();
	const live = begin();
	const raw = text.split("\n")[1];
	messageEnd({ message: { ...message, content: [raw, "\n" + raw, " " + raw].map(text => ({ type: "text", text })) } });
	expect(live(raw, { isStreaming: false })).toBe("");
});

it("keeps an unconfirmed old home-relative path readable without linking it to another home", () => {
	const { start, transform } = load();
	const raw = ':artifact{path="~/older.txt"}\n\nNext\n\n:artifact{path="' + file + '"}';
	const entry = { type: "message", id: "reply", message: { ...message, content: [{ type: "text", text: raw }] } };
	const card = { type: "custom", customType: "pi-artifacts", id: "files", data: [{ path: file, label: "" }] };
	start({}, { mode: "tui", ui: { setWidget: vi.fn() }, sessionManager: {
		getEntry: () => entry, getBranch: () => [entry, card], getLeafId: () => card.id,
	} });
	const body = transform[0](raw, { isStreaming: false, messageId: entry.id });
	expect(body).toContain("~/older.txt");
	expect(body).not.toMatch(/:artifact|file:|one\.mp4/);
});

it("skips tool turns, errors, aborted output, other modes and ordinary paths", () => {
	const { end } = load();
	for (const patch of [
		{ toolResults: [{}] }, { outcome: "error" }, { outcome: "aborted" },
		{ message: { ...message, stopReason: "length" } },
		{ message: { ...message, content: [{ type: "text", text: file }] } },
	]) expect(end({ ...turn, ...patch }, ui)).toBeUndefined();
	expect(end(turn, { mode: "rpc" })).toBeUndefined();
});

it("keeps a stop reply containing tool calls out of delivery cards and the picker", async () => {
	const { begin, messageEnd, command, start, end, transform } = load();
	const reply = { ...message, content: [...message.content, { type: "toolCall", name: "write" }] };
	const entry = { type: "message", id: "tool", message: reply };
	const sessionManager = { getEntry: () => entry, getBranch: () => [entry], getLeafId: () => entry.id };
	start({}, { mode: "tui", ui: { setWidget: vi.fn() }, sessionManager });
	const live = begin();
	messageEnd({ message: reply });
	expect(live(text, { isStreaming: false })).toBe(text);
	expect(transform[0](text, { isStreaming: false, messageId: entry.id })).toBe(text);
	expect(end({ ...turn, message: reply }, ui)).toBeUndefined();
	const notify = vi.fn();
	await command("", { mode: "tui", sessionManager, ui: { notify } });
	expect(notify).toHaveBeenCalledWith("No files in this branch.", "info");
});

it("uses the active branch for each invocation, across independent instances", async () => {
	const one = load(), two = load();
	const branch = one.end(turn, ui).entries;
	const select = vi.fn().mockResolvedValue("Copy path");
	const notify = vi.fn();
	const ctx = (entries: unknown[]) => ({
		mode: "tui", sessionManager: { getBranch: () => entries }, ui: { select, notify },
	});
	await two.command("", ctx([]));
	expect(select).not.toHaveBeenCalled();
	await one.command("", ctx(branch));
	expect(copy).toHaveBeenCalledWith(file);
	await two.command("", ctx([]));
	expect(copy).toHaveBeenCalledTimes(1);
	expect(notify).toHaveBeenLastCalledWith("No files in this branch.", "info");
});
