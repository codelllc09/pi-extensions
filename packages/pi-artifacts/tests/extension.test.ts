import { tmpdir } from "node:os";
import { join } from "node:path";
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
	artifacts({ on, registerCommand, registerMarkdownTransformer, registerEntryRenderer } as unknown as ExtensionAPI);
	const hook = (name: string) => on.mock.calls.find(([key]) => key === name)![1];
	return {
		before: hook("before_agent_start"),
		end: hook("turn_end"),
		transform: registerMarkdownTransformer.mock.calls[0],
		command: registerCommand.mock.calls[0][1].handler,
		render: registerEntryRenderer.mock.calls[0][1],
	};
}
const file = join(tmpdir(), "one.mp4");
const text = 'Ready\n:artifact[Demo]{path="' + file + '"}';
const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] };
const turn = { message, outcome: "completed", toolResults: [], entries: [] };
const ui = { mode: "tui" };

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

it("skips tool turns, errors, aborted output, other modes and ordinary paths", () => {
	const { end } = load();
	for (const patch of [
		{ toolResults: [{}] }, { outcome: "error" }, { outcome: "aborted" },
		{ message: { ...message, stopReason: "length" } },
		{ message: { ...message, content: [{ type: "text", text: file }] } },
	]) expect(end({ ...turn, ...patch }, ui)).toBeUndefined();
	expect(end(turn, { mode: "rpc" })).toBeUndefined();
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
