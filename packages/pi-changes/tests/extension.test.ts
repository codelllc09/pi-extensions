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
	const start = () => hook("before_agent_start")({}, { mode, cwd });
	start();
	const previous = { type: "custom", customType: "other" };
	return {
		start, previous,
		write(path: string, toolName = "write", isError = false) {
			const event = { toolName, toolCallId: "a", input: { path }, isError };
			hook("tool_call")(event);
			writeFileSync(join(cwd, path), "fixture\n");
			hook("tool_result")(event);
			hook("tool_execution_end")(event);
		},
		finish: (again = false) => hook("agent_before_settle")({
			entries: [previous], continue: again, context: { pendingMessages: [] },
		}),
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

it("skips failed tools, shell commands and non-interactive runs", () => {
	const tui = fixture();
	tui.write("failed", "write", true);
	tui.write("shell", "bash");
	expect(tui.finish()).toBeUndefined();
	const rpc = fixture("rpc");
	rpc.write("other");
	expect(rpc.finish()).toBeUndefined();
});
