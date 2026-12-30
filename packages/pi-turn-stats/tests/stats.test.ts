// Exercise both the session data and the unmodified Pi assistant renderer.
import { AssistantMessageComponent, initTheme, type SessionEntry, type Theme } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { Container, Spacer, stripTerminalSequences, Text, visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, expect, it, vi } from "vitest";
import { attachStats } from "../index.ts";
import { formatStats, summarize } from "../stats.ts";

beforeAll(() => { initTheme("dark", false); });

const start = new Date(2026, 11, 29, 1, 7).getTime();

function reply(tokens: number, timestamp = start, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	return {
		role: "assistant", api: "fixture", model: "fixture", provider: "test", timestamp, durationMs: 1200, stopReason,
		content: [{ type: "text", text: "Result" }],
		usage: { ...cost, totalTokens: tokens, reasoning: 50, cost: { ...cost, total: 0 } },
	};
}

function message(id: string, value: unknown, recordedAt = start + 500) {
	return { type: "message", id, parentId: null, timestamp: new Date(recordedAt).toISOString(), message: value } as SessionEntry;
}

function branch(last: AssistantMessage) {
	return [
		message("user", { role: "user" }),
		message("request", reply(900, start - 2000, "toolUse")),
		message("read", { role: "toolResult", toolName: "read", isError: false }),
		message("bash", { role: "toolResult", toolName: "bash", isError: true }),
		message("result", last),
	];
}

function screen(chat: Container, width = 80) {
	return chat.render(width).map(line => stripTerminalSequences(line).trim()).filter(Boolean);
}

function session(entries: SessionEntry[]) {
	return { getLeafId: () => entries.at(-1)?.id ?? null, getBranch: vi.fn(() => entries) };
}

it("counts completed tools once and sums model requests, without adding reasoning twice", () => {
	const data = branch(reply(1200));
	const original = structuredClone(data);
	const totals = summarize(data);
	expect(totals.byId.get("result")).toEqual({ tools: 2, failed: 1, tokens: 2100, finished: start + 1200 });
	expect(totals.byId.size).toBe(1);
	expect(data).toEqual(original);
});

it("formats the time in local time, including midnight, noon and a change of date", () => {
	const stats = { tools: 1, failed: 0, tokens: 1, finished: new Date(2026, 4, 10, 0, 1).getTime() };
	expect(formatStats(stats, 80)).toBe("> 1 tool · 1 token · done 5/10 12:01 AM");
	stats.finished = new Date(2026, 4, 10, 12, 7).getTime();
	stats.tokens = 1_300_000;
	expect(formatStats(stats, 80)).toContain("1.3M tokens · done 5/10 12:07 PM");
});

it("keeps whole fields and prioritizes failed tools when the terminal narrows", () => {
	const stats = { tools: 2, failed: 1, tokens: 2100, finished: start };
	expect(formatStats(stats, 84)).toBe("> 2 tools · **1 failed** · 2.1k tokens · done 12/29 1:07 AM");
	expect(formatStats(stats, 25)).toBe("> 2 tools · **1 failed**");
	expect(formatStats(stats, 13)).toBe("> **1 failed**");
	for (let width = 0; width < 100; width++) expect(visibleWidth(formatStats(stats, width).replaceAll("**", ""))).toBeLessThanOrEqual(width);
	expect(formatStats({ tools: 0, failed: 0, tokens: 0 }, 80)).toBe("");
});

it("renders a single italic Markdown quote with a highlighted failure, including after resize", () => {
	const chat = new Container();
	const last = reply(1200);
	chat.addChild(new AssistantMessageComponent(last));
	const theme = {
		italic: (s: string) => "\x1b[3m" + s + "\x1b[23m",
		fg: (key: string, s: string) => (key === "warning" ? "\x1b[33m" : "\x1b[37m") + s + "\x1b[39m",
	} as Theme;
	const view = attachStats(chat, session(branch(last)), theme);
	const line = chat.render(84).at(-1)!;
	expect(stripTerminalSequences(line).trim()).toBe("│ 2 tools · 1 failed · 2.1k tokens · done 12/29 1:07 AM");
	expect(line).toContain("\x1b[3m");
	expect(line).toContain("\x1b[33m1 failed");
	expect(screen(chat, 13)).toEqual(["Result", "│ 1 failed"]);
	chat.invalidate();
	expect(chat.render(84).at(-1)).toBe(line);
	view.dispose();
});

it("shows the line between the final answer and actions, not on a live request", () => {
	const chat = new Container();
	const last = reply(1200);
	const entries = branch(last);
	const result = entries.pop()!;
	const manager = session(entries);
	const view = attachStats(chat, manager);
	const row = new AssistantMessageComponent(last);
	chat.addChild(row);
	chat.addChild(new Text("Actions", 0, 0));
	expect(screen(chat)).toEqual(["Result", "Actions"]);
	entries.push(result);
	const expected = ["Result", "│ 2 tools · 1 failed · 2.1k tokens · done 12/29 1:07 AM", "Actions"];
	expect(screen(chat)).toEqual(expected);
	row.updateContent({ ...last });
	chat.invalidate();
	expect(screen(chat)).toEqual(expected);
	expect(manager.getBranch).toHaveBeenCalledTimes(2);
	view.dispose();
	expect(screen(chat)).toEqual(["Result", "Actions"]);
});

it("moves the reply action gap above the quote without shifting the button hit area", () => {
	const chat = new Container();
	const last = reply(1200);
	chat.addChild(new AssistantMessageComponent(last));
	const actions = Object.assign(new Container(), { entry: { customType: "pi-reply-actions" } });
	const click = vi.fn(() => ({ handled: true }));
	function rebuild() {
		actions.clear();
		actions.addChild(new Spacer(1));
		actions.addChild({ render: () => ["Copy  Reply  Fork"], invalidate() {}, handleMouse: click });
	}
	rebuild();
	const view = attachStats(chat, session(branch(last)));
	chat.addChild(actions);
	function check() {
		const lines = chat.render(80).map(line => stripTerminalSequences(line).trim());
		const y = lines.indexOf("Copy  Reply  Fork");
		expect(lines.slice(y - 3, y)).toEqual(["Result", "", expect.stringMatching(/^│ 2 tools/)]);
		chat.handleMouse({ type: "click", button: "left", x: 8, y, screenX: 8, screenY: y,
			width: 80, height: lines.length, shift: false, ctrl: false, alt: false });
		expect(click).toHaveBeenCalledWith(expect.objectContaining({ y: 0, x: 8 }));
		click.mockClear();
	}
	check();
	expect(chat.render(10).slice(-2)).toEqual(["", "Copy  Reply  Fork"]);
	rebuild();
	check();
	view.dispose();
	expect(chat.render(80).slice(-2)).toEqual(["", "Copy  Reply  Fork"]);
	const replay = attachStats(chat, session(branch(last)));
	check();
	replay.dispose();
});

it("leaves unrelated entries alone and adds no blank line for hidden stats", () => {
	const chat = new Container();
	const last = reply(1200);
	chat.addChild(new AssistantMessageComponent(last));
	const other = Object.assign(new Container(), { entry: { customType: "unrelated" } });
	other.addChild(new Spacer(1));
	other.addChild(new Text("Other", 0, 0));
	chat.addChild(other);
	const before = chat.render(10);
	const view = attachStats(chat, session(branch(last)));
	expect(chat.render(80).map(line => stripTerminalSequences(line).trim()).slice(-5))
		.toEqual(["Result", "", expect.stringMatching(/^│ 2 tools/), "", "Other"]);
	expect(chat.render(10)).toEqual(before);
	view.dispose();
});

it("handles plain replies, restored history, missing durations and matching CC summaries", () => {
	const chat = new Container();
	const last = reply(1200);
	delete last.durationMs;
	const entries = branch(last);
	const cc = { type: "custom", parentId: "result", id: "cc", customType: "agent-summary",
		timestamp: new Date(start).toISOString(), data: { failed: 1, durationMs: 2150, endedAt: start + 60_000 } } as const;
	entries.push(cc, message("second", { role: "user" }), message("another", reply(123)));
	const saved = (id: string) => new AssistantMessageComponent({ ...last }, false, undefined, undefined, 1, [], id);
	chat.addChild(saved("result"));
	const summary = Object.assign(new Container(), { entry: cc });
	summary.addChild(new Text("Old summary", 0, 0));
	chat.addChild(summary);
	chat.addChild(saved("another"));
	const before = screen(chat);
	const view = attachStats(chat, session(entries));
	expect(screen(chat)).toEqual(["Result", "│ 2 tools · 1 failed · 2.1k tokens · done 12/29 1:08 AM",
		"Result", "│ 123 tokens · done 12/29 1:07 AM"]);
	view.dispose();
	expect(screen(chat)).toEqual(before);
});

it("does not mark partial responses as done or carry their tools into a new request", () => {
	for (const reason of ["aborted", "error", "pending", "length", "toolUse"] as const) {
		const entries = branch(reply(10, start, reason));
		const last = reply(123, start + 60000);
		delete last.durationMs;
		entries.push(message("next", { role: "user" }), message("reply", last, start + 62000));
		const totals = summarize(entries);
		expect(totals.byId.size).toBe(1);
		expect(totals.byId.get("reply")).toEqual({ tools: 0, failed: 0, tokens: 123, finished: start + 62000 });
	}
});

it("keeps two sessions, repeated loads and rebuilt conversations isolated", () => {
	const a = new Container(), b = new Container();
	const first = reply(1200), second = reply(100);
	const left = session(branch(first)), right = session([message("second", second)]);
	const original = a.addChild;
	const av = attachStats(a, left);
	const bv = attachStats(b, right);
	a.addChild(new AssistantMessageComponent(first));
	b.addChild(new AssistantMessageComponent(second));
	expect(screen(a)[1]).toContain("2.1k tokens");
	expect(screen(b)[1]).toContain("100 tokens");
	av.dispose();
	expect(a.addChild).toBe(original);
	expect(screen(a)).toEqual(["Result"]);
	const again = attachStats(a, left);
	b.clear();
	b.addChild(new AssistantMessageComponent(second));
	expect(screen(b)[1]).toContain("100 tokens");
	bv.dispose();
	expect(screen(a)).toHaveLength(2);
	again.dispose();
	expect(screen(a)).toEqual(["Result"]);
});
