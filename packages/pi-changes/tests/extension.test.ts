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
	changes({ on, registerEntryRenderer: vi.fn() } as unknown as ExtensionAPI);
	const hook = (name: string) => on.mock.calls.find(([key]) => key === name)![1];
	const entries = new Map<string, unknown>();
	let leaf: string | null = null;
	const sessionManager = { getLeafId: () => leaf, getEntry: (id: string) => entries.get(id) };
	const start = () => hook("before_agent_start")({}, { mode, cwd, sessionManager });
	start();
	const previous = { type: "custom", customType: "other" };
	return {
		start, previous, cwd,
		append(data: unknown, customType = "pi-artifacts") {
			const id = String(entries.size);
			entries.set(id, { type: "custom", customType, data, parentId: leaf });
			leaf = id;
		},
		write(path: string, toolName = "write", isError = false) {
			const event = { toolName, toolCallId: "a", input: { path }, isError };
			hook("tool_call")(event);
			writeFileSync(join(cwd, path), "fixture\n");
			hook("tool_result")(event);
			hook("tool_execution_end")(event);
		},
		finish: (again = false) => hook("agent_before_settle")({
			entries: [previous], continue: again, context: { pendingMessages: [] },
		}, { sessionManager }),
		abort: () => hook("agent_settled")({ aborted: true }),
		close: () => hook("session_shutdown")(),
	};
}

it("isolates overlapping sessions, restarts and shutdowns", () => {
	const a = fixture(), b = fixture();
	a.write("first");
	b.write("second");
	a.close();
	expect(b.finish(true)).toBeUndefined();
	expect(b.finish().entries).toEqual([b.previous, {
		type: "custom", customType: "pi-changes", data: [{ path: "second", counts: { added: 1, removed: 0 } }],
	}]);
	b.abort();
	b.start();
	expect(b.finish()).toBeUndefined();
	b.write("third");
	b.start();
	expect(b.finish()).toBeUndefined();
});

it("excludes all deliveries in this run, including folded files, without importing the other extension", () => {
	const a = fixture();
	const files = ["one", "two", "three", "four"];
	for (const file of files) a.write(file);
	a.append(files.map(file => ({ path: join(a.cwd, file), label: "" })));
	a.append([], "unrelated");
	expect(a.finish()).toBeUndefined();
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
	expect(a.finish().entries[1].data).toEqual(["prior", "other"].map(path =>
		({ path, counts: { added: 1, removed: 0 } })));
});

it("skips failed tools, shell commands and non-interactive runs", () => {
	const tui = fixture();
	tui.write("failed", "write", true);
	tui.write("shell", "bash");
	expect(tui.finish()).toBeUndefined();
	const rpc = fixture("rpc");
	rpc.write("other");
	expect(rpc.finish()).toBeUndefined();
});
