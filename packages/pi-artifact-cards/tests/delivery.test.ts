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
	const cwd = mkdtempSync(join(tmpdir(), "pi-delivery-test-"));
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
		next() {
			hook("turn_start")({}, ctx);
			hook("message_start")({ message: { role: "assistant" } }, ctx);
		},
		end: () => hook("agent_end")({}, ctx),
		status: (path: string) => deliver(path)[0].status,
		append(data: unknown, customType = "pi-artifacts") {
			const id = String(entries.size);
			entries.set(id, { type: "custom", customType, data, parentId: leaf });
			leaf = id;
		},
		write(path: string, toolName = "write", isError = false, finalError = isError, text = "fixture\n") {
			const event = { toolName, toolCallId: "a", input: { path }, isError };
			hook("tool_call")(event, ctx);
			writeFileSync(join(cwd, path), text);
			hook("tool_result")(event, ctx);
			hook("tool_execution_end")({ toolName, toolCallId: "a", isError: finalError, result: {} }, ctx);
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

it("never appends a summary for a code-only run, a continuation or an abort", () => {
	const a = fixture();
	a.write("build.ts");
	a.write("index.html");
	a.write("manual.md");
	expect(a.beforeSettle()).toBeUndefined();
	a.next();
	a.write("test.js");
	a.finish();
	a.start();
	a.write("index.html", "edit", false, false, "updated");
	a.finish(true);
	expect(a.appendEntry).not.toHaveBeenCalled();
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
	expect(a.appendEntry).toHaveBeenCalledTimes(1);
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
	expect(a.appendEntry).not.toHaveBeenCalled();
});

it("does not reuse evidence across overlapping sessions, restarts or shutdowns", () => {
	const a = fixture(), b = fixture();
	a.write("file");
	b.write("file");
	a.close();
	a.finish();
	expect(a.status(join(a.cwd, "file"))).toBeUndefined();
	expect(b.status(join(b.cwd, "file"))).toBe("new");
	b.start();
	expect(b.status(join(b.cwd, "file"))).toBeUndefined();
	b.finish();
	expect(a.appendEntry).not.toHaveBeenCalled();
	expect(b.appendEntry).not.toHaveBeenCalled();
});

it("uses the final result when a downstream hook changes the tool verdict", () => {
	const a = fixture();
	a.write("accepted", "write", true, false);
	a.write("rejected", "write", false, true);
	expect(a.status(join(a.cwd, "accepted"))).toBe("new");
	expect(a.status(join(a.cwd, "rejected"))).toBeUndefined();
	a.finish();
	expect(a.appendEntry).not.toHaveBeenCalled();
});

it.each(["rpc", "print"])("leaves %s mode alone", mode => {
	const a = fixture(mode);
	a.write("file");
	a.finish();
	expect(a.appendEntry).not.toHaveBeenCalled();
});
