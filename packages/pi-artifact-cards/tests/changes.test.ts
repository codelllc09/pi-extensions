import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import artifacts from "../artifacts.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(mode = "tui", events = createEventBus()) {
	const cwd = mkdtempSync(join(tmpdir(), "changes-test-"));
	dirs.push(cwd);
	const on = vi.fn();
	const appendEntry = vi.fn();
	artifacts({
		on, appendEntry, events, registerEntryRenderer: vi.fn(), registerCommand: vi.fn(), registerMarkdownTransformer: vi.fn(),
	} as unknown as ExtensionAPI);
	const hook = (name: string) => on.mock.calls.find(([key]) => key === name)?.[1];
	const entries = new Map<string, unknown>();
	let leaf: string | null = null;
	const sessionManager = {
		getLeafId: () => leaf, getEntry: (id: string) => entries.get(id), getBranch: () => [...entries.values()],
	};
	const ctx = { mode, cwd, sessionManager, ui: { setWidget: vi.fn() } };
	const start = () => hook("before_agent_start")({ systemPromptOptions: { sections: {} } }, ctx);
	const init = () => hook("session_start")({}, ctx);
	const deliver = (path: string, commitReply = false) => {
		const text = ':artifact[Demo]{path="' + path + '"}';
		const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] };
		if (commitReply) {
			entries.set("reply", { id: "reply", type: "message", parentId: leaf, message });
			leaf = "reply";
		}
		const proposal = hook("turn_end")({
			message, messageEntryId: "reply", outcome: "completed", toolResults: [], entries: [],
		}, ctx);
		return proposal.entries[0].data;
	};
	init();
	start();
	return {
		init, start, appendEntry, cwd, deliver,
		next: () => hook("message_start")({ message: { role: "assistant" } }, ctx),
		end: () => hook("agent_end")({}, ctx),
		status: (path: string) => deliver(path)[0].status,
		append(data: unknown, customType = "pi-artifacts") {
			const id = String(entries.size);
			entries.set(id, { type: "custom", customType, data, parentId: leaf });
			leaf = id;
		},
		write(path: string, toolName = "write", isError = false, finalError = isError, text = "fixture\n") {
			const event = { toolName, toolCallId: "a", input: { path }, isError };
			hook("tool_call")(event);
			writeFileSync(join(cwd, path), text);
			hook("tool_result")(event);
			hook("tool_execution_end")({ toolName, toolCallId: "a", isError: finalError, result: {} });
		},
		beforeSettle() {
			return hook("agent_before_settle")?.({
				entries: [], continue: false, context: { pendingMessages: [] },
			}, { sessionManager });
		},
		finish: (aborted = false) => hook("agent_settled")({ aborted }, { sessionManager }),
		close: () => hook("session_shutdown")(),
	};
}

it("scopes delivery statuses to the active session and successful tools", () => {
	const bus = createEventBus();
	const a = fixture("tui", bus), b = fixture("tui", bus);
	a.write("first");
	const path = join(a.cwd, "first");
	expect(a.status(path)).toBe("new");
	expect(b.status(path)).toBeUndefined();
	a.write("other", "bash");
	a.write("failed", "write", false, true);
	for (const name of ["other", "failed", "unknown"]) expect(a.status(join(a.cwd, name))).toBeUndefined();
	b.write("second");
	a.init();
	expect(a.status(path)).toBeUndefined();
	a.start();
	a.write("first", "edit", false, false, "overwritten");
	expect(a.status(path)).toBe("modified");
	a.finish();
	expect(a.status(path)).toBeUndefined();
	a.start();
	a.write("third");
	a.close();
	expect(a.status(join(a.cwd, "third"))).toBeUndefined();
	expect(b.status(join(b.cwd, "second"))).toBe("new");
	b.close();
});

it("restores the same observed status after a later hook drops the entire draft", () => {
	const a = fixture();
	const path = join(a.cwd, "first");
	writeFileSync(path, "old");
	a.write("first", "edit");
	a.write("other");
	const data = [{ path, label: "Demo", status: "modified" }];
	expect(a.deliver(path, true)).toEqual(data);
	a.end();
	expect(a.appendEntry).toHaveBeenCalledWith("pi-artifacts", data);
	a.append(data);
	a.finish();
	expect(a.appendEntry).toHaveBeenLastCalledWith("pi-changes", [
		{ path: "other", status: "new", counts: { added: 1, removed: 0 } },
	]);
});

it("resets committed deliveries only, even with extra queries and queued follow-ups", () => {
	const a = fixture();
	const path = join(a.cwd, "file");
	a.write("file");
	a.write("other");
	expect(a.status(path)).toBe("new");
	a.next(); // A proposal that never committed cannot erase the observation.
	expect(a.status(path)).toBe("new");
	a.append([{ path, label: "" }]);
	expect(a.status(path)).toBe("new");
	a.next();
	a.write("file", "write", false, false, "overwritten");
	expect(a.status(path)).toBe("modified");
	a.append([{ path, label: "" }]);
	expect(a.status(path)).toBe("modified");
	a.next();
	expect(a.status(path)).toBeUndefined();
	expect(a.status(join(a.cwd, "other"))).toBe("new");
	a.finish();
	expect(a.appendEntry).toHaveBeenCalledWith("pi-changes", [
		{ path: "other", status: "new", counts: { added: 1, removed: 0 } },
	]);
});

it("isolates overlapping sessions, restarts and shutdowns", () => {
	const a = fixture(), b = fixture();
	a.write("first");
	b.write("second");
	a.close();
	a.finish();
	expect(a.appendEntry).not.toHaveBeenCalled();
	b.finish();
	expect(b.appendEntry).toHaveBeenCalledWith("pi-changes", [{ path: "second", status: "new", counts: { added: 1, removed: 0 } }]);
	b.start();
	b.write("third");
	b.start();
	b.finish();
	expect(b.appendEntry).toHaveBeenCalledTimes(1);
});

it("waits for the final settlement even if a later extension continues the agent", () => {
	const a = fixture();
	a.write("one");
	expect(a.beforeSettle()).toBeUndefined();
	a.append([], "other");
	a.write("two");
	a.append([{ path: join(a.cwd, "one"), label: "" }]);
	expect(a.beforeSettle()).toBeUndefined();
	a.finish();
	a.finish();
	expect(a.appendEntry).toHaveBeenCalledTimes(1);
	expect(a.appendEntry).toHaveBeenCalledWith("pi-changes", [{ path: "two", status: "new", counts: { added: 1, removed: 0 } }]);
});

it("excludes all deliveries in this run, including folded files", () => {
	const a = fixture();
	const files = ["one", "two", "three", "four"];
	for (const file of files) a.write(file);
	a.append(files.map(file => ({ path: join(a.cwd, file), label: "" })));
	a.append([], "unrelated");
	a.finish();
	expect(a.appendEntry).not.toHaveBeenCalled();
});

it("keeps prior deliveries, unrelated entries and files with the same basename elsewhere", () => {
	const a = fixture();
	const file = (name: string) => ({ path: join(a.cwd, name), label: "" });
	a.append([file("prior")]);
	a.start();
	for (const path of ["prior", "other", "delivered"]) a.write(path);
	a.append([file("other")], "unrelated");
	a.append([file(join("nested", "other")), file("delivered"), null, { path: "prior", label: "" }]);
	a.append({});
	a.finish();
	expect(a.appendEntry).toHaveBeenCalledWith("pi-changes", ["prior", "other"].map(path =>
		({ path, status: "new", counts: { added: 1, removed: 0 } })));
});

it("does not duplicate a card already committed by another installation in the same run", () => {
	const a = fixture();
	a.write("foo");
	a.append([{ path: "foo", counts: { added: 1, removed: 0 } }], "pi-changes");
	a.finish();
	expect(a.appendEntry).not.toHaveBeenCalled();
	a.start();
	a.write("bar");
	a.finish();
	expect(a.appendEntry).toHaveBeenCalledTimes(1);
});

it("accepts a successful final result even after another handler temporarily marked it failed", () => {
	const a = fixture();
	a.write("restored-status", "write", true, false);
	a.finish();
	expect(a.appendEntry).toHaveBeenCalledWith("pi-changes", [
		{ path: "restored-status", status: "new", counts: { added: 1, removed: 0 } },
	]);
});

it("filters only files confirmed by the adjacent delivery card in this session", () => {
	const cwd = mkdtempSync(join(tmpdir(), "changes-replay-"));
	dirs.push(cwd);
	const on = vi.fn(), registerEntryRenderer = vi.fn();
	artifacts({
		on, registerEntryRenderer, events: createEventBus(), registerCommand: vi.fn(), registerMarkdownTransformer: vi.fn(),
	} as unknown as ExtensionAPI);
	const files = {
		type: "custom", id: "files", customType: "pi-artifacts", data: [{ path: join(cwd, "file.md"), label: "" }],
	};
	const reply = { type: "message", id: "reply", message: { role: "assistant", stopReason: "stop", content: [] } };
	const entries = new Map<string | number, unknown>([
		["files", files], ["reply", reply],
		["summary", { type: "custom", customType: "summary", parentId: "files" }],
		["next", { type: "message", parentId: "summary" }],
		["earlier", { type: "custom", customType: "pi-changes", parentId: "files" }],
		["branch", { type: "branch_summary", parentId: "files" }],
		["cycle", { type: "custom", customType: "other", parentId: "cycle" }],
	]);
	let branch: { id: string | number }[] = [reply, files];
	let original = cwd;
	let parentSession: string | undefined;
	const sessionManager = {
		getLeafId: () => branch.at(-1)?.id, getBranch: () => branch,
		getCwd: () => cwd, getHeader: () => ({ cwd: original, parentSession }), getSessionId: () => "s",
		getEntry: (id: string) => entries.get(id),
	};
	const hook = (name: string) => on.mock.calls.find(([key]) => key === name)?.[1];
	hook("session_start")({}, { mode: "tui", ui: { setWidget: vi.fn() }, sessionManager });
	const data = ["file.md", "other.ts"].map(path => ({ path, counts: { added: 1, removed: 0 } }));
	const theme = { fg: (_k: string, s: string) => s, bold: (s: string) => s };
	const changes = registerEntryRenderer.mock.calls.find(([name]) => name === "pi-changes")![1];
	const render = (parentId: string | number, rows = data) =>
		changes({ parentId, data: rows }, {}, theme)?.render(80).join("\n");
	expect(render("summary")).toContain("Changes · 1");
	expect(render("summary")).not.toContain("file.md");
	expect(render("summary")).toContain("+1 −0");
	expect(render("summary", data.slice(0, 1))).toBeUndefined();
	expect(render("next")).toContain("Changes · 2");
	expect(render("earlier")).toContain("Changes · 2");
	expect(render("branch")).toContain("Changes · 2");
	expect(render("cycle")).toContain("Changes · 2");
	original = join(cwd, "other");
	expect(render("summary")).toContain("Changes · 2");
	original = cwd;
	parentSession = join(cwd, "parent.jsonl");
	expect(render("summary")).toContain("Changes · 2");
	parentSession = undefined;
	branch = [reply];
	expect(render("summary")).toContain("Changes · 2");
	const malformed = { ...files, id: 41 };
	entries.set(41, malformed);
	branch = [reply, malformed];
	expect(render(41)).toContain("Changes · 2");
	hook("session_shutdown")();
	expect(data).toHaveLength(2);
});

it("skips failed tools, late failures, shell commands, aborts and non-interactive runs", () => {
	const tui = fixture();
	tui.write("failed", "write", true);
	tui.write("late-failure", "write", false, true);
	tui.write("shell", "bash");
	tui.finish();
	tui.start();
	tui.write("aborted");
	tui.finish(true);
	expect(tui.appendEntry).not.toHaveBeenCalled();
	const rpc = fixture("rpc");
	rpc.write("other");
	rpc.finish();
	expect(rpc.appendEntry).not.toHaveBeenCalled();
});

it.each(["current", "legacy"])("blocks a second click after a %s Changes fold, only in that session", renderer => {
	const events = createEventBus();
	const on = vi.fn(), registerEntryRenderer = vi.fn();
	artifacts({
		on, events, registerEntryRenderer, registerCommand: vi.fn(), registerMarkdownTransformer: vi.fn(),
	} as unknown as ExtensionAPI);
	const hook = (name: string) => on.mock.calls.find(([key]) => key === name)![1];
	const sessionManager = { getSessionId: () => "one", getLeafId: () => null, getBranch: () => [] };
	const ui = { setWidget: (_name: string, render?: (ui: { mode: string }) => unknown) => render?.({ mode: "fullscreen" }) };
	hook("session_start")({}, { mode: "tui", sessionManager, ui });
	const render = registerEntryRenderer.mock.calls.find(([name]) => name === "pi-artifacts")![1];
	const panel = render({ id: "files", data: [{ path: join(tmpdir(), "file.md"), label: "" }] }, {}, {});
	const press = { type: "press", button: "left", screenX: 9, screenY: 10 };
	const fold = (sessionId: string) => events.emit("pi-changes:toggle", { sessionId, x: 9, y: 10 });
	fold("other");
	expect(panel.handleMouse(press)).toBeUndefined();
	if (renderer === "legacy") {
		fold("one");
	} else {
		const changes = registerEntryRenderer.mock.calls.find(([name]) => name === "pi-changes")![1];
		const data = Array.from({ length: 4 }, (_, i) => ({ path: "source-" + i, counts: null }));
		const theme = { fg: (_k: string, s: string) => s, bold: (s: string) => s };
		const summary = changes({ parentId: null, data }, {}, theme);
		const y = summary.render(80).findIndex((line: string) => line.includes("1 more"));
		expect(y).toBeGreaterThan(0);
		const emit = vi.spyOn(events, "emit");
		expect(summary.handleMouse({ ...press, type: "click", x: 3, y })).toEqual({ handled: true, render: true });
		expect(emit).not.toHaveBeenCalled();
	}
	expect(panel.handleMouse({ ...press, screenY: 11 })).toBeUndefined();
	expect(panel.handleMouse(press)).toEqual({ handled: true, render: false });
	hook("session_shutdown")();
});
