// Exercise Pi's real component rendering and mouse layout without a terminal or network.
import { AssistantMessageComponent, initTheme, ToolExecutionComponent, UserMessageComponent,
	type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { Container, stripTerminalSequences, Text, type TUI } from "@earendil-works/pi-tui";
import { beforeAll, expect, it, vi } from "vitest";
import cleanView from "../index.ts";
import { attachTranscript } from "../transcript.ts";

beforeAll(() => { initTheme("dark", false); });

function reply(label: string, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	return {
		role: "assistant", api: "test", model: "fixture", provider: "test", timestamp: 1, stopReason,
		usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
		content: [
			{ type: "thinking", thinking: "reason-" + label },
			{ type: "text", text: label },
			...(stopReason === "toolUse" ? [{ type: "toolCall" as const, id: label, name: "probe", arguments: {} }] : []),
		],
	};
}

function tool(label: string, isError = false) {
	const row = new ToolExecutionComponent("probe", label, {}, {}, undefined,
		{ requestRender() {} } as TUI, process.cwd());
	row.updateResult({ content: [{ type: "text", text: "result-" + label }], isError });
	return row;
}

function addRun(chat: Container, label: string, hidden = true, replay = false) {
	const answer = reply("answer-" + label);
	const narration = reply("progress-" + label, "toolUse");
	const component = (m: AssistantMessage) => new AssistantMessageComponent(
		m, hidden, undefined, "Private label", 1, [], replay ? "entry" : undefined,
	);
	chat.addChild(new UserMessageComponent("ask-" + label));
	chat.addChild(component(narration));
	chat.addChild(tool(label));
	chat.addChild(component(answer));
	return { answer, narration };
}

const lines = (chat: Container, width = 80) => chat.render(width).map(s => stripTerminalSequences(s).trim());
const isToggle = (line: string) => /^[▸▾](?: |$)/.test(line);
const toggles = (chat: Container) => lines(chat).filter(isToggle);
const text = (chat: Container) => lines(chat).filter(line => line && !isToggle(line)).join("|");

function clickToggle(chat: Container, index = 0, width = 80, x = 1) {
	const frame = lines(chat, width);
	const y = frame.map((line, i) => isToggle(line) ? i : -1).filter(i => i >= 0)[index];
	expect(y).toBeDefined();
	const event = { type: "click" as const, x, y, screenX: x, screenY: y, width, height: frame.length,
		shift: false, ctrl: false, alt: false };
	expect(chat.handleMouse({ ...event, button: "right" })).toBeUndefined();
	expect(chat.handleMouse({ ...event, button: "left" })?.handled).toBe(true);
}

it.each([true, false])("shows just the live run and restores the original layout (hideThinking=%s)", hidden => {
	const chat = new Container();
	addRun(chat, "first", hidden, true);
	const before = text(chat);
	const view = attachTranscript(chat, { requestRender() {} });
	const clean = "ask-first|answer-first";
	expect(text(chat)).toBe(clean);
	expect(toggles(chat)).toEqual(["▸ Completed"]);
	view.start();
	const run = addRun(chat, "second", hidden);
	const original = structuredClone(run);
	const rows = [...chat.children];
	expect(text(chat)).toMatch(/^ask-first\|answer-first\|ask-second\|reason-progress-second.*result-second.*reason-answer-second/);
	expect(toggles(chat)).toHaveLength(1);
	view.start(); // A retry is still part of the same run.
	expect(text(chat)).toContain("result-second");
	view.settle();
	expect(text(chat)).toBe(clean + "|ask-second|answer-second");
	expect(lines(chat).filter(line => !isToggle(line))).toEqual(linesOfPlainAnswers(["first", "second"]));
	view.toggle();
	expect(text(chat)).toContain("reason-progress-first");
	expect(text(chat)).toContain("result-second");
	view.toggle();
	chat.invalidate();
	expect(lines(chat, 24).filter(line => line && !isToggle(line)).join("|")).toBe(clean + "|ask-second|answer-second");
	expect(chat.children).toEqual(rows);
	expect(run).toEqual(original);
	view.dispose();
	expect(text(chat).startsWith(before)).toBe(true);
	expect(text(chat).includes("Private label")).toBe(hidden);
});

function linesOfPlainAnswers(labels: string[]) {
	const chat = new Container();
	for (const label of labels) {
		chat.addChild(new UserMessageComponent("ask-" + label));
		const message = reply("answer-" + label);
		message.content.shift();
		chat.addChild(new AssistantMessageComponent(message));
	}
	return lines(chat);
}

it("keeps only time in the clickable disclosure and includes tool execution", () => {
	const chat = new Container();
	const { narration, answer } = addRun(chat, "run", true, true);
	narration.timestamp = new Date(2026, 4, 9, 14, 35, 36).getTime();
	narration.durationMs = 1100;
	narration.usage.totalTokens = 900;
	answer.timestamp = narration.timestamp + 7_500;
	answer.durationMs = 2500;
	answer.usage.totalTokens = 1200;
	addRun(chat, "other");
	const view = attachTranscript(chat, { requestRender() {} });
	expect(toggles(chat)).toEqual(["▸ Completed in 10s", "▸ Completed"]);
	const frame = lines(chat);
	const y = frame.findIndex(isToggle);
	expect(chat.handleMouse({ type: "click", button: "left", x: 20, y, screenX: 20, screenY: y,
		width: 80, height: frame.length, shift: false, ctrl: false, alt: false })).toBeUndefined();
	clickToggle(chat, 0, 80, 12);
	expect(toggles(chat)[0]).toBe("▾ Completed in 10s");
	expect(text(chat)).toContain("result-run");
	expect(lines(chat).join("|")).not.toMatch(/tokens|done |1 tool|failed/);
	view.dispose();
});

it.each([
	[125, "<1s"], [10_000, "10s"], [60_000, "1min"], [125_999, "2min5s"],
	[3_600_000, "1h"], [5_643_000, "1h34min3s"],
] as const)("formats elapsed %i ms and preserves the toggle in narrow terminals", (ms, label) => {
	const chat = new Container();
	const answer = reply("ok");
	answer.durationMs = ms;
	chat.addChild(new AssistantMessageComponent(answer));
	const view = attachTranscript(chat, { requestRender() {} });
	expect(toggles(chat)[0]).toBe("▸ Completed in " + label);
	expect(lines(chat, 14)[0]).toBe("▸ " + label);
	clickToggle(chat, 0, 14);
	expect(text(chat)).toContain("reason-ok");
	view.dispose();
});

it("uses saved timestamps and takes the recorded agent duration when present", () => {
	const chat = new Container();
	const answer = reply("replay");
	const saved = new Date(answer.timestamp + 4000).toISOString();
	chat.addChild(new AssistantMessageComponent(answer, true, undefined, undefined, 1, [], "entry", saved));
	const view = attachTranscript(chat, { requestRender() {} });
	expect(toggles(chat)).toEqual(["▸ Completed in 4s"]);
	const data = { failed: 0, durationMs: 17_999, endedAt: 45_000 };
	chat.addChild(Object.assign(new Container(), { entry: { type: "custom", customType: "agent-summary", data } }));
	expect(toggles(chat)).toEqual(["▸ Completed in 17s"]);
	view.dispose();
});

it.each([["aborted", "Aborted"], ["error", "Failed"], ["length", "Truncated"]] as const)(
	"does not label a %s reply as completed", (reason, label) => {
		const chat = new Container();
		chat.addChild(new AssistantMessageComponent({ ...reply("incomplete", reason), durationMs: 2350 }));
		const view = attachTranscript(chat, { requestRender() {} });
		expect(toggles(chat)).toEqual(["▸ " + label + " after 2s"]);
		view.dispose();
	},
);

it("folds failed tools while keeping partial answers, warnings and truncation visible", () => {
	const chat = new Container();
	const view = attachTranscript(chat, { requestRender() {} });
	view.start();
	chat.addChild(new Text("Warning from Pi", 0, 0));
	chat.addChild(tool("failed", true));
	for (const reason of ["aborted", "length", "error"] as const) {
		chat.addChild(new AssistantMessageComponent(reply("partial-" + reason, reason)));
	}
	view.settle();
	const frame = text(chat);
	expect(frame).toContain("Warning from Pi");
	expect(frame).not.toContain("result-failed");
	expect(toggles(chat)[0]).toBe("▸ Failed");
	expect(frame).toContain("partial-aborted|Operation aborted");
	expect(frame).toContain("partial-length|Response was truncated");
	expect(frame).toContain("partial-error|Error:");
	expect(frame).not.toContain("reason-");
	clickToggle(chat);
	expect(text(chat)).toContain("result-failed");
	view.dispose();
});

it("folds marked commentary within a final reply without guessing about plain text", () => {
	const chat = new Container();
	const view = attachTranscript(chat, { requestRender() {} });
	const msg = reply("summary");
	const block = (phase: string, text: string) => ({
		type: "text" as const, text, textSignature: JSON.stringify({ v: 1, id: text, phase }),
	});
	msg.content.push(block("commentary", "working"), block("final_answer", "finished"),
		{ type: "text", text: "extra", textSignature: "{broken" });
	const original = structuredClone(msg);
	const row = new AssistantMessageComponent(msg);
	chat.addChild(row);
	expect(text(chat)).toBe("summary|finished|extra");
	view.toggle();
	expect(text(chat)).toContain("summary|working|finished|extra");
	view.toggle();
	expect(text(chat)).toBe("summary|finished|extra");
	expect(msg).toEqual(original);
	view.dispose();
	expect(text(chat)).toContain("working");
});

it("keeps unmarked text and explicit finals, and never restores stale content", () => {
	const chat = new Container();
	const view = attachTranscript(chat, { requestRender() {} });
	const message = reply("progress", "toolUse");
	message.stopReason = "stop";
	const row = new AssistantMessageComponent(message);
	chat.addChild(row);
	expect(text(chat)).toBe("");
	const final = reply("with-call", "toolUse");
	final.content.push({ type: "text", text: "final", textSignature: '{"v":1,"id":"reply","phase":"final_answer"}' });
	row.updateContent(final);
	expect(text(chat)).toBe("with-call|final");
	row.updateContent(reply("replacement"));
	view.toggle();
	expect(text(chat)).toBe("reason-replacement|replacement");
	view.dispose();
	expect(text(chat)).toBe("reason-replacement|replacement");
});

it("waits for a completed result and folds either outcome", () => {
	const chat = new Container();
	const view = attachTranscript(chat, { requestRender() {} });
	const row = tool("partial");
	const result = { content: [{ type: "text", text: "unfinished" }], isError: false };
	row.updateResult(result, true);
	chat.addChild(row);
	expect(text(chat)).toContain("unfinished");
	expect(toggles(chat)).toEqual([]);
	row.updateResult(result);
	expect(text(chat)).toBe("");
	expect(toggles(chat)).toEqual(["▸"]);
	row.updateResult({ ...result, isError: true });
	expect(text(chat)).toBe("");
	expect(toggles(chat)).toEqual(["▸"]);
	clickToggle(chat);
	expect(text(chat)).toContain("unfinished");
	clickToggle(chat);
	expect(text(chat)).toBe("");
	view.dispose();
});

it("folds mixed tool groups and statistics once, leaving unrelated entries visible", () => {
	const chat = new Container();
	const view = attachTranscript(chat, { requestRender() {} });
	const group = new Container();
	group.addChild(tool("one"));
	group.addChild(tool("two"));
	const summary = (customType: string, failed: number) => {
		const row = Object.assign(new Container(), {
			entry: { type: "custom", customType, data: { failed, reads: 2, durationMs: 134 } },
		});
		row.addChild(new Text(customType + "-" + failed, 0, 0));
		return row;
	};
	view.start();
	chat.addChild(new AssistantMessageComponent(reply("batch", "toolUse")));
	chat.addChild(group);
	chat.addChild(new AssistantMessageComponent(reply("answer")));
	chat.addChild(summary("agent-summary", 0));
	chat.addChild(summary("other", 0));
	expect(text(chat)).toContain("result-one");
	view.settle();
	expect(text(chat)).toBe("answer|other-0");
	expect(toggles(chat)).toEqual(["▸ Completed"]);
	view.toggle();
	expect(text(chat)).toContain("result-two");
	expect(text(chat)).toContain("agent-summary-0");
	view.toggle();
	group.addChild(tool("error", true));
	chat.addChild(summary("agent-summary", 1));
	expect(text(chat)).toBe("answer|other-0");
	expect(toggles(chat)).toEqual(["▸ Completed"]);
	clickToggle(chat);
	expect(text(chat)).toContain("result-error");
	expect(text(chat)).toContain("agent-summary-1");
	expect(toggles(chat)).toEqual(["▾ Completed"]);
	view.dispose();
});

it("toggles individual turns independently, including after resizing or toggling all", () => {
	const chat = new Container();
	const view = attachTranscript(chat, { requestRender() {} });
	addRun(chat, "one");
	addRun(chat, "two");
	const folded = "▸ Completed", open = "▾ Completed";
	expect(toggles(chat)).toEqual([folded, folded]);
	clickToggle(chat, 0);
	expect(toggles(chat)).toEqual([open, folded]);
	expect(text(chat)).toContain("reason-progress-one");
	expect(text(chat)).not.toContain("result-two");
	clickToggle(chat, 1, 40);
	expect(toggles(chat)).toEqual([open, open]);
	clickToggle(chat, 0);
	expect(toggles(chat)).toEqual([folded, open]);
	expect(text(chat)).not.toContain("result-one");
	expect(text(chat)).toContain("result-two");
	view.toggle();
	expect(toggles(chat)).toEqual([open, open]);
	view.toggle();
	expect(toggles(chat)).toEqual([folded, folded]);
	clickToggle(chat, 1);
	view.start();
	expect(toggles(chat)).toEqual([folded, folded]);
	view.dispose();
});

it("offers a toggle for thinking alone and none for plain replies or empty thinking", () => {
	const chat = new Container();
	const view = attachTranscript(chat, { requestRender() {} });
	const plain = reply("plain");
	plain.content.shift();
	chat.addChild(new UserMessageComponent("first"));
	chat.addChild(new AssistantMessageComponent(plain));
	chat.addChild(new AssistantMessageComponent({ ...plain, content: [
		{ type: "thinking", thinking: " " }, { type: "text", text: "nothing hidden" },
	] }));
	expect(toggles(chat)).toEqual([]);
	chat.addChild(new UserMessageComponent("second"));
	chat.addChild(new AssistantMessageComponent(reply("thought"), true));
	expect(toggles(chat)).toEqual(["▸ Completed"]);
	clickToggle(chat);
	expect(text(chat)).toContain("reason-thought");
	expect(toggles(chat)).toEqual(["▾ Completed"]);
	clickToggle(chat);
	expect(text(chat)).not.toContain("reason-thought");
	view.dispose();
});

it("keeps replay folded across mid-run rebuilds, then follows live updates and keyboard toggles", () => {
	const chat = new Container();
	const view = attachTranscript(chat, { requestRender() {} });
	view.start();
	chat.clear();
	addRun(chat, "old", false, true);
	const answer = new AssistantMessageComponent(undefined, true);
	chat.addChild(answer);
	answer.updateContent(reply("stream", "pending"), true);
	expect(text(chat)).toBe("ask-old|answer-old|reason-stream|stream");
	answer.updateContent(reply("done"), false);
	expect(text(chat)).toContain("reason-done");
	view.settle();
	expect(text(chat)).toBe("ask-old|answer-old|done");
	answer.setHideThinkingBlock(false);
	expect(text(chat)).toBe("ask-old|answer-old|done");
	view.toggle();
	expect(text(chat)).toContain("reason-done");
	view.start();
	expect(text(chat)).toBe("ask-old|answer-old|done");
	view.dispose();
});

it("dispatches clicks to visible rows after collapse, expansion and resize", () => {
	const chat = new Container();
	const view = attachTranscript(chat, { requestRender() {} });
	addRun(chat, "tap");
	const click = vi.fn(() => ({ handled: true }));
	chat.addChild({ render: () => ["target"], invalidate() {}, handleMouse: click });
	for (const width of [80, 40, 60]) {
		const frame = lines(chat, width);
		const y = frame.indexOf("target");
		chat.handleMouse({ type: "click", button: "left", x: 0, y, screenX: 0, screenY: y,
			width, height: frame.length, shift: false, ctrl: false, alt: false });
		expect(click).toHaveBeenLastCalledWith(expect.objectContaining({ y: 0, screenY: y }));
		view.toggle();
	}
	expect(click).toHaveBeenCalledTimes(3);
	view.dispose();
});

function session() {
	const chat = new Container();
	const document = new Container();
	document.addChild(chat);
	const tui = { children: [document], requestRender: vi.fn() };
	const ui = {
		notify: vi.fn(),
		setWidget: (_key: string, factory?: (screen: typeof tui) => unknown) => factory?.(tui),
	};
	const events = new Map<string, Function>();
	const registerShortcut = vi.fn();
	cleanView({ on: (event: string, handler: Function) => events.set(event, handler), registerShortcut } as unknown as ExtensionAPI);
	return {
		chat, ui, registerShortcut,
		emit: (event: string, mode = "tui") => events.get(event)?.({}, { ui, mode }),
		toggle: () => registerShortcut.mock.calls[0][1].handler(),
	};
}

it("isolates two sessions through repeated starts, a retry and interleaved shutdown", () => {
	const a = session(), b = session();
	const original = a.chat.render;
	a.emit("session_start");
	a.emit("session_start");
	b.emit("session_start");
	a.emit("agent_start");
	addRun(a.chat, "A");
	addRun(b.chat, "B");
	a.emit("agent_end");
	expect(text(a.chat)).toContain("result-A");
	expect(text(b.chat)).toBe("ask-B|answer-B");
	a.emit("agent_settled");
	expect(text(a.chat)).toBe("ask-A|answer-A");
	b.toggle();
	expect(text(b.chat)).toContain("result-B");
	expect(text(a.chat)).not.toContain("result-A");
	a.emit("session_shutdown");
	expect(a.chat.render).toBe(original);
	b.toggle();
	expect(text(b.chat)).toBe("ask-B|answer-B");
	b.emit("session_shutdown");
	expect(b.chat.render).toBe(original);
});

it("does not attach to RPC or replace user shortcut preferences", () => {
	vi.stubEnv("PI_CLEAN_VIEW_KEY", " F6 ");
	try {
		const app = session();
		app.emit("session_start", "rpc");
		expect(app.chat.render).toBe(Container.prototype.render);
		expect(app.registerShortcut.mock.calls[0][0]).toBe("f6");
		vi.stubEnv("PI_CLEAN_VIEW_KEY", "");
		expect(session().registerShortcut).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllEnvs();
	}
});
