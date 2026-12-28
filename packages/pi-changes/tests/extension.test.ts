import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import changes from "../changes.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(mode = "tui") {
	const cwd = mkdtempSync(join(tmpdir(), "changes-test-"));
	dirs.push(cwd);
	const on = vi.fn();
	const appendEntry = vi.fn();
	changes({ on, appendEntry, registerEntryRenderer: vi.fn() } as unknown as ExtensionAPI);
	const hook = (name: string) => on.mock.calls.find(([key]) => key === name)?.[1];
	const entries = new Map<string, unknown>();
	let leaf: string | null = null;
	const sessionManager = { getLeafId: () => leaf, getEntry: (id: string) => entries.get(id) };
	const start = () => hook("before_agent_start")({}, { mode, cwd, sessionManager });
	start();
	return {
		start, appendEntry, cwd,
		append(data: unknown, customType = "pi-artifacts") {
			const id = String(entries.size);
			entries.set(id, { type: "custom", customType, data, parentId: leaf });
			leaf = id;
		},
		write(path: string, toolName = "write", isError = false, finalError = isError) {
			const event = { toolName, toolCallId: "a", input: { path }, isError };
			hook("tool_call")(event);
			writeFileSync(join(cwd, path), "fixture\n");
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

it("isolates overlapping sessions, restarts and shutdowns", () => {
	const a = fixture(), b = fixture();
	a.write("first");
	b.write("second");
	a.close();
	a.finish();
	expect(a.appendEntry).not.toHaveBeenCalled();
	b.finish();
	expect(b.appendEntry).toHaveBeenCalledWith("pi-changes", [{ path: "second", counts: { added: 1, removed: 0 } }]);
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
	expect(a.appendEntry).toHaveBeenCalledWith("pi-changes", [{ path: "two", counts: { added: 1, removed: 0 } }]);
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
		({ path, counts: { added: 1, removed: 0 } })));
});

it("accepts a successful final result even after another handler temporarily marked it failed", () => {
	const a = fixture();
	a.write("restored-status", "write", true, false);
	a.finish();
	expect(a.appendEntry).toHaveBeenCalledWith("pi-changes", [
		{ path: "restored-status", counts: { added: 1, removed: 0 } },
	]);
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
