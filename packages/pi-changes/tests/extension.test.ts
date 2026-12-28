import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import changes from "../changes.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(mode = "tui", events = createEventBus()) {
	const cwd = mkdtempSync(join(tmpdir(), "changes-test-"));
	dirs.push(cwd);
	const on = vi.fn();
	const appendEntry = vi.fn();
	changes({ on, appendEntry, events, registerEntryRenderer: vi.fn() } as unknown as ExtensionAPI);
	const hook = (name: string) => on.mock.calls.find(([key]) => key === name)?.[1];
	const entries = new Map<string, unknown>();
	let leaf: string | null = null;
	const sessionManager = { getLeafId: () => leaf, getEntry: (id: string) => entries.get(id) };
	const start = () => hook("before_agent_start")({}, { mode, cwd, sessionManager });
	const init = () => hook("session_start")({}, { mode, sessionManager, ui: { setWidget: vi.fn() } });
	init();
	start();
	return {
		init, start, appendEntry, cwd,
		next: () => hook("message_start")({ message: { role: "assistant" } }, { sessionManager }),
		status(path: string) {
			const statuses = new Map([[path, undefined]]);
			events.emit("pi-changes:status", { session: sessionManager, statuses });
			return statuses.get(path);
		},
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

it("scopes status requests to the active session and successful tools", () => {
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
	const emit = vi.fn((_name: string, query: { sessionId: string; cardId: string; paths: Set<string> }) => {
		if (query.sessionId === "s" && query.cardId === "files") query.paths.add(join(cwd, "file.md"));
	});
	changes({ on, registerEntryRenderer, events: { emit, on: vi.fn() } } as unknown as ExtensionAPI);
	const entries = new Map<string, unknown>([
		["files", { type: "custom", id: "files", customType: "pi-artifacts" }],
		["summary", { type: "custom", customType: "summary", parentId: "files" }],
		["next", { type: "message", parentId: "summary" }],
		["earlier", { type: "custom", customType: "pi-changes", parentId: "files" }],
	]);
	let original = cwd;
	let parentSession: string | undefined;
	const sessionManager = {
		getCwd: () => cwd, getHeader: () => ({ cwd: original, parentSession }), getSessionId: () => "s",
		getEntry: (id: string) => entries.get(id),
	};
	const hook = (name: string) => on.mock.calls.find(([key]) => key === name)?.[1];
	hook("session_start")({}, { mode: "tui", ui: { setWidget: vi.fn() }, sessionManager });
	const data = ["file.md", "other.ts"].map(path => ({ path, counts: { added: 1, removed: 0 } }));
	const theme = { fg: (_k: string, s: string) => s, bold: (s: string) => s };
	const render = (parentId: string, rows = data) =>
		registerEntryRenderer.mock.calls[0][1]({ parentId, data: rows }, {}, theme)?.render(80).join("\n");
	expect(render("summary")).toContain("Changes · 1");
	expect(render("summary")).not.toContain("file.md");
	expect(render("summary")).toContain("+1 −0");
	expect(render("summary", data.slice(0, 1))).toBeUndefined();
	expect(render("next")).toContain("Changes · 2");
	expect(render("earlier")).toContain("Changes · 2");
	original = join(cwd, "other");
	expect(render("summary")).toContain("Changes · 2");
	original = cwd;
	parentSession = join(cwd, "parent.jsonl");
	expect(render("summary")).toContain("Changes · 2");
	parentSession = undefined;
	emit.mockImplementation(() => {});
	expect(render("summary")).toContain("Changes · 2");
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
