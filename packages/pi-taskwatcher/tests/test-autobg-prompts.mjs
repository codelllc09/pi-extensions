// Exercise pi's real prompt wrapper and asynchronous dispatch without wall-clock waits.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as drain } from "node:timers/promises";
import { ExtensionRunner } from "@earendil-works/pi-coding-agent";

Object.assign(process.env, {
	PI_AUTOBG_STALL_S: "30", PI_AUTOBG_ABORT_S: "60", PI_AUTOBG_TICK_MS: "5000",
	PI_AUTOBG_CLEANUP: "0", PI_AUTOBG_WAKE_BATCH_MS: "100",
});
const { default: autobg } = await import("../autobg.ts");

function setup(t, before = new Map()) {
	const handlers = new Map();
	const events = [], pending = [], errors = [], sent = [];
	const runner = new ExtensionRunner([{ handlers: before }, { handlers }], {}, process.cwd(), {}, {});
	runner.onError((error) => errors.push(error));
	const log = (event) => events.push([event, Date.now()]);
	const wait = () => new Promise((resolve, reject) => pending.push({ resolve, reject }));
	runner.setUIContext({ confirm: wait, input: wait, notify: () => log("warn") }, "interactive");
	autobg({
		on: (name, fn) => handlers.set(name, [(event, ctx) => fn(event, { ui: ctx.ui, abort: () => log("abort") })]),
		registerTool() {}, registerCommand() {},
		sendUserMessage(text, options) { sent.push(options.deliverAs); },
	});
	mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 0 });
	t.after(async () => {
		await runner.emit({ type: "session_shutdown" });
		mock.timers.reset();
		assert.deepEqual(errors, []);
	});
	return {
		runner, events, pending, sent, ui: runner.createContext().ui,
		start: (id) => runner.emit({ type: "tool_execution_start", toolCallId: id, toolName: id }),
		advance(ms) {
			// Advance one second at a time so each timer sees its own timestamp.
			while (ms > 0) {
				const step = Math.min(ms, 1000 - Date.now() % 1000);
				mock.timers.tick(step);
				ms -= step;
			}
		},
	};
}

test("another session cannot stop a watch or flush its pending message", async (t) => {
	const { start, advance, events, sent } = setup(t);
	const other = {};
	const messages = [];
	autobg({
		on(name, handle) { other[name] = handle; },
		registerTool() {}, registerCommand() {},
		sendUserMessage(text) { messages.push(text); },
	});
	await start("first");
	other.agent_end();
	other.ui_prompt_start();
	advance(60000);
	assert.deepEqual(events, [["warn", 30000], ["abort", 60000]]);
	assert.deepEqual(sent, ["steer"]);
	other.session_shutdown();
	assert.deepEqual(messages, []);
	advance(100);
	assert.deepEqual(sent, ["steer", "followUp"]);
});

test("overlapping prompts protect all watched calls until the last one closes", async (t) => {
	const { ui, start, pending, events, advance } = setup(t);
	await start("first");
	const approval = ui.confirm("Approve?", "");
	const input = ui.input("Name");
	await start("second");
	await drain();
	advance(65000);
	pending[0].resolve(false);
	await approval;
	advance(65000);
	assert.deepEqual(events, []);
	pending[1].resolve("ok");
	await input;
	advance(60000);
	assert.deepEqual(events, [["warn", 160000], ["warn", 160000], ["abort", 190000], ["abort", 190000]]);
});

test("closing just before a tick grants a full silence window", async (t) => {
	const { ui, start, pending, events, advance } = setup(t);
	await start("edge");
	const approval = ui.confirm("Approve?", "");
	await drain();
	advance(119900);
	assert.deepEqual(events, []);
	pending[0].resolve(true);
	await approval;
	advance(60100);
	assert.deepEqual(events, [["warn", 150000], ["abort", 180000]]);
});

test("short rejected prompt between ticks also resets silence", async (t) => {
	const { ui, start, pending, events, advance } = setup(t);
	await start("short");
	advance(25100);
	const approval = ui.confirm("Approve?", "");
	await drain();
	advance(4800);
	pending[0].reject(new Error("cancelled"));
	await assert.rejects(approval, /cancelled/);
	advance(60100);
	assert.deepEqual(events, [["warn", 60000], ["abort", 90000]]);
});

test("a delayed start delivered after end does not disable the next run", async (t) => {
	let release;
	const gate = new Promise((resolve) => { release = resolve; });
	const before = new Map([["ui_prompt_start", [() => gate]]]);
	const { runner, ui, start, pending, events, advance } = setup(t, before);
	const approval = ui.confirm("Approve?", "");
	pending[0].resolve(false);
	await approval;
	await drain();
	release();
	await drain();
	await runner.emit({ type: "agent_end" });
	await start("later");
	advance(60000);
	assert.deepEqual(events, [["warn", 30000], ["abort", 60000]]);
});

test("shutdown clears an open prompt and tools without prompt events still time out", async (t) => {
	const { runner, start, events, advance } = setup(t);
	await runner.emit({ type: "ui_prompt_start" });
	await start("old");
	await runner.emit({ type: "session_shutdown" });
	await runner.emit({ type: "session_start" });
	await start("new");
	advance(60000);
	assert.deepEqual(events, [["warn", 30000], ["abort", 60000]]);
});
