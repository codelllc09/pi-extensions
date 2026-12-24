// Exercise pi's real prompt wrapper and asynchronous dispatch without wall-clock waits.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as drain } from "node:timers/promises";
import { createExtensionRuntime, ExtensionRunner } from "@earendil-works/pi-coding-agent";

Object.assign(process.env, {
	PI_AUTOBG_STALL_S: "30", PI_AUTOBG_ABORT_S: "60", PI_AUTOBG_TICK_MS: "5000",
	PI_AUTOBG_CLEANUP: "0", PI_AUTOBG_WAKE_BATCH_MS: "100",
});
const { default: autobg } = await import("../autobg.ts");

function setup(t, before = new Map()) {
	mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 0 });
	t.after(() => mock.timers.reset());
	return openRunner(t, before);
}

function openRunner(t, before = new Map(), manager = { getSessionId: () => "same-session" }) {
	const handlers = new Map();
	const events = [], pending = [], errors = [], sent = [];
	const runner = new ExtensionRunner(
		[{ handlers: before }, { handlers }], createExtensionRuntime(), process.cwd(), manager, {},
	);
	runner.onError((error) => errors.push(error));
	const log = (event) => events.push([event, Date.now()]);
	runner.bindCore({}, { abort: () => log("abort") });
	const wait = () => new Promise((resolve, reject) => pending.push({ resolve, reject }));
	runner.setUIContext({ confirm: wait, input: wait, notify: () => log("warn") }, "interactive");
	autobg({
		on: (name, fn) => handlers.set(name, [fn]),
		registerTool() {}, registerCommand() {},
		sendUserMessage(text, options) { sent.push(options.deliverAs); },
	});
	t.after(async () => {
		await runner.emit({ type: "session_shutdown", reason: "quit" });
		assert.deepEqual(errors, []);
	});
	return {
		runner, manager, events, pending, sent, ui: runner.createContext().ui,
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

test("repeated starts and a cancelled switch leave other runners alone", async t => {
	const { hasUI, emit } = ExtensionRunner.prototype;
	const first = setup(t);
	const second = openRunner(t, new Map([["session_before_switch", [() => ({ cancel: true })]]]));
	for (const session of [first, second]) {
		await session.runner.emit({ type: "session_start", reason: "startup" });
		await session.runner.emit({ type: "session_start", reason: "startup" });
		await session.start("slow");
	}
	assert.equal(ExtensionRunner.prototype.hasUI, hasUI);
	assert.equal(ExtensionRunner.prototype.emit, emit);
	first.advance(60_000);
	await first.runner.emit({ type: "session_shutdown", reason: "quit" });
	assert.equal(first.runner.emit, emit);
	const result = await second.runner.emit({ type: "session_before_switch", reason: "new" });
	assert.equal(result.cancel, true);
	second.advance(200);
	assert.deepEqual(first.sent, ["steer"]);
	assert.deepEqual(second.sent, ["steer", "followUp"]);
});

test("the registered shutdown handler still works on a non-extensible runner", async t => {
	const { runner, start, sent, advance } = setup(t);
	Object.preventExtensions(runner);
	await runner.emit({ type: "session_start", reason: "startup" });
	await start("slow");
	advance(60_000);
	await runner.emit({ type: "session_shutdown", reason: "quit" });
	advance(200);
	assert.deepEqual(sent, ["steer"]);
});

test("shutdown preserves other extensions' dispatch wrappers", async t => {
	const { runner } = setup(t);
	const events = [];
	const emit = runner.emit.bind(runner);
	const earlier = event => { events.push(event.type); return emit(event); };
	runner.emit = earlier;
	await runner.emit({ type: "session_start", reason: "startup" });
	await runner.emit({ type: "session_shutdown", reason: "quit" });
	assert.equal(runner.emit, earlier);
	await runner.emit({ type: "session_start", reason: "startup" });
	const observed = runner.emit;
	const later = event => observed(event);
	runner.emit = later;
	await runner.emit({ type: "session_shutdown", reason: "quit" });
	assert.equal(runner.emit, later);
	assert.deepEqual(events, ["session_start", "session_shutdown", "session_start", "session_shutdown"]);
});

for (const reason of ["reload", "quit", "new", "resume", "fork"]) {
	test(`${reason} stops the batch while an earlier shutdown handler is waiting`, async t => {
		const gate = Promise.withResolvers();
		let waiting = false;
		const before = new Map([["session_shutdown", [() => {
			waiting = true;
			return gate.promise;
		}]]]);
		const { runner, start, sent, advance } = setup(t, before);
		const emit = runner.emit;
		await runner.emit({ type: "session_start", reason: "startup" });
		await start("slow");
		advance(60_000); // The stall warning went out, the abort follow-up is waiting.
		assert.deepEqual(sent, ["steer"]);
		const closing = runner.emit({ type: "session_shutdown", reason });
		try {
			assert.ok(waiting);
			advance(200);
			assert.deepEqual(sent, ["steer"]);
		} finally {
			gate.resolve();
			await closing;
		}
		const next = openRunner(t, new Map(), runner.createContext().sessionManager);
		await next.runner.emit({ type: "session_start", reason: reason === "reload" ? "reload" : "startup" });
		assert.equal(runner.emit, emit);
		advance(200);
		assert.deepEqual(sent, ["steer"]);
		assert.deepEqual(next.sent, reason === "reload" ? ["followUp"] : []);
	});
}

for (const reason of ["quit", "new", "resume", "fork"]) {
	test(`${reason} revokes a pending reload before an earlier handler finishes`, async t => {
		const gate = Promise.withResolvers();
		const slow = event => event.reason === reason ? gate.promise : undefined;
		const old = setup(t, new Map([["session_shutdown", [slow]]]));
		const emit = old.runner.emit;
		await old.runner.emit({ type: "session_start", reason: "startup" });
		await old.start("slow");
		old.advance(60_000);
		await old.runner.emit({ type: "session_shutdown", reason: "reload" });
		const closing = old.runner.emit({ type: "session_shutdown", reason });
		try {
			const late = openRunner(t, new Map(), old.manager);
			await late.runner.emit({ type: "session_start", reason: "reload" });
			old.advance(200);
			assert.deepEqual(old.sent, ["steer"]);
			assert.deepEqual(late.sent, []);
		} finally {
			gate.resolve();
			await closing;
		}
		assert.equal(old.runner.emit, emit);
	});
}

test("/reload can resume a batch held by an earlier version of autobg", async t => {
	const { runner, manager, sent, advance } = setup(t);
	// A real reload keeps the old module's object and prototype.
	const sessions = globalThis[Symbol.for("pi-taskwatcher.autobg.reloading")];
	const loading = { count: 1 };
	const previous = {
		id: manager.getSessionId(), loading, tasks: new Map(),
		held: [{ kind: "followUp", text: "queued before the update" }],
		reloadTimer: setTimeout(() => assert.fail("handoff expired"), 60_000),
		close() { this.current = undefined; },
	};
	sessions.set(manager, previous);
	await runner.emit({ type: "session_start", reason: "reload" });
	advance(200);
	assert.deepEqual(sent, []);
	previous.loading = undefined;
	loading.resume();
	advance(200);
	assert.deepEqual(sent, ["followUp"]);
	assert.equal(sessions.has(manager), false);
});

for (const reason of ["shutdown before startup", "changed session ID"]) {
	test(`a reload discards the previous batch on ${reason}`, async t => {
		const old = setup(t);
		await old.runner.emit({ type: "session_start", reason: "startup" });
		await old.start("slow");
		old.advance(60_000);
		await old.runner.emit({ type: "session_shutdown", reason: "reload" });

		if (reason === "shutdown before startup") {
			const interrupted = openRunner(t, new Map(), old.manager);
			await interrupted.runner.emit({ type: "session_shutdown", reason: "new" });
		} else {
			old.manager.getSessionId = () => "different-session";
		}

		const next = openRunner(t, new Map(), old.manager);
		await next.runner.emit({ type: "session_start", reason: "reload" });
		next.advance(1_000);
		assert.deepEqual(old.sent, ["steer"]);
		assert.deepEqual(next.sent, []);
		// The replacement must still be able to send its own notices.
		await next.start("fresh");
		next.advance(60_200);
		assert.deepEqual(next.sent, ["steer", "followUp"]);
	});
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
