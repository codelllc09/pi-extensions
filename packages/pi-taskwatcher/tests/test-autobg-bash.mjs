// Fast checks for the handoff between the tool result and the shell's real exit.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir, constants } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = await mkdtemp(join(tmpdir(), "autobg-bash-"));
after(() => rm(root, { recursive: true, force: true }));
Object.assign(process.env, {
	PI_TASK_STATUS_DIR: root,
	PI_AUTOBG_DIR: join(root, "logs"),
	PI_AUTOBG_WAKE_BATCH_MS: "100",
	PI_AUTOBG_TOUCH_S: "10",
	PI_AUTOBG_CLEANUP: "0",
	PI_AUTOBG_MAX_LOG_KB: "1",
});
const {
	default: autobg, AutoBgState, OutputTail, runBash, listBackgroundTasks,
	shellExitCode, scanBgArtifacts, shellInvocation, silenceHint,
} = await import("../autobg.ts");

function openSession(id, { load = autobg, reloadedFrom } = {}) {
	const handlers = {};
	const messages = [];
	const notices = [];
	let tool, list;
	const ctx = {
		sessionManager: reloadedFrom?.sessionManager ?? { getSessionId: () => id },
		ui: { notify: message => notices.push(message) },
	};
	load({
		on(name, handler) { handlers[name] = handler; },
		registerTool(definition) { tool = definition; },
		registerCommand(_name, command) { list = command.handler; },
		sendUserMessage(text) { messages.push(text); },
	});
	handlers.session_start({ type: "session_start", reason: reloadedFrom ? "reload" : "startup" }, ctx);
	return {
		messages,
		notices,
		async run(command) {
			const result = await tool.execute("probe", { command, timeout: 0.1 });
			const id = /task id: (\S+)/.exec(result.content[0].text)?.[1];
			assert.ok(id);
			return id;
		},
		async list() {
			await list("", ctx);
			return notices.at(-1);
		},
		sessionManager: ctx.sessionManager,
		endTurnWithPendingMessages: () => handlers.turn_end({ type: "turn_end" }, { hasPendingMessages: () => true }),
		close: (reason = "quit") => handlers.session_shutdown({ type: "session_shutdown", reason }, ctx),
	};
}

test("shell transport keeps commands out of argv where pi expects env or stdin", () => {
	const base = { PATH: "/bin" };

	const argv = shellInvocation({ args: ["-c"] }, "echo hi", base);
	assert.deepEqual(argv, { args: ["-c", "echo hi"], env: base, fromStdin: false });

	const stdin = shellInvocation({ args: ["-s"], commandTransport: "stdin" }, "echo hi", base);
	assert.deepEqual(stdin, { args: ["-s"], env: base, fromStdin: true });

	const runner = { args: ["-c", ": runner"], commandTransport: "env" };
	const env = shellInvocation(runner, "echo hi", base);
	assert.deepEqual(env, {
		args: ["-c", ": runner"],
		env: { PATH: "/bin", PI_BASH_COMMAND: "echo hi" },
		fromStdin: false,
	});
	assert.deepEqual(base, { PATH: "/bin" });
});

test("silence hints keep POSIX commands and protect native switches from Git Bash", () => {
	const log = join(root, "task.log");
	assert.equal(
		silenceHint(4321, log, "linux"),
		"inspect the process (ps; the log at " + log + "), " +
			"and if it is stuck, kill 4321 and proceed differently.",
	);
	assert.equal(
		silenceHint(4321, log, "win32"),
		"inspect the process (MSYS2_ARG_CONV_EXCL='*' tasklist /FI \"PID eq 4321\"; the log at " + log + "), " +
			"and if it is stuck, kill it with MSYS2_ARG_CONV_EXCL='*' taskkill /PID 4321 /T /F and proceed differently.",
	);
});

test("Git Bash can run the suggested inspection and passes native kill switches intact", {
	skip: process.platform !== "win32",
}, async () => {
	const hint = silenceHint(process.pid, join(root, "task.log"));
	const inspect = hint.match(/process \(([^;]+)/)[1];
	const stop = hint.match(/kill it with (.+) and proceed/)[1];
	// Capture the exact native arguments without ever invoking taskkill.
	assert.match(stop, / taskkill /);
	const capture = stop.replace(" taskkill ", " node -p 'JSON.stringify(process.argv.slice(1))' ");
	const output = [];
	const result = await runBash(new AutoBgState({}), inspect + " && " + capture, root, {
		onData: chunk => output.push(chunk),
	});
	assert.equal(result.exitCode, 0);
	const text = Buffer.concat(output).toString();
	assert.match(text, /node\.exe/i);
	assert.ok(text.includes(JSON.stringify(["/PID", String(process.pid), "/T", "/F"])));
});

test("exit codes preserve failures and identify signals", () => {
	assert.equal(shellExitCode({ exitCode: 0 }), 0);
	assert.equal(shellExitCode({ exitCode: 23 }), 23);
	assert.equal(shellExitCode({ exitCode: null, signalCode: "SIGTERM" }), 128 + constants.signals.SIGTERM);
	assert.equal(shellExitCode({ exitCode: null, signalCode: null }), 1);
});

test("preflight failures never start a background task", async () => {
	const onData = () => assert.fail("unexpected output");
	await assert.rejects(runBash(new AutoBgState({}), "echo x", root, { onData, signal: AbortSignal.abort() }), /aborted/);
	await assert.rejects(runBash(new AutoBgState({}), "echo x", join(root, "absent"), { onData }), /Working directory/);
});

test("aborting a foreground command stops its child processes", { timeout: 10000 }, async () => {
	const controller = new AbortController();
	let output = "";
	let pid;
	const running = runBash(new AutoBgState({}), "node -e 'console.log(process.pid); setTimeout(() => {}, 60000)'", root, {
		timeout: 30,
		onData: (chunk) => { output += chunk.toString(); },
		signal: controller.signal,
	});
	try {
		for (let i = 0; i < 100 && !pid; i++) {
			await sleep(50);
			pid = Number(/(\d+)/.exec(output)?.[1]) || undefined;
		}
		assert.ok(pid, `child pid not reported: ${JSON.stringify(output)}`);
		controller.abort();
		await assert.rejects(running, /aborted/);
		let alive = true;
		for (let i = 0; i < 40; i++) {
			await sleep(50);
			try {
				process.kill(pid, 0);
			} catch {
				alive = false;
				break;
			}
		}
		assert.equal(alive, false, `child process ${pid} survived abort`);
		pid = undefined; // Do not signal a PID after confirming the child is gone.
	} finally {
		controller.abort();
		await running.catch(() => {});
		if (pid) {
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				/* already gone */
			}
		}
	}
});

test("an exited shell keeps its status during the output grace period", { timeout: 10000 }, async t => {
	// Let the real shell exit before advancing the 90 ms deadline. Git Bash
	// startup alone can otherwise take longer than the entire test window.
	const closed = Promise.withResolvers();
	const spawn = childProcess.spawn;
	t.after(() => {
		// Restore the real timers before rebinding the imports used by later tests.
		t.mock.timers.reset();
		childProcess.spawn = spawn;
		syncBuiltinESMExports();
	});
	childProcess.spawn = (...args) => {
		const child = spawn(...args);
		child.once("close", closed.resolve);
		return child;
	};
	syncBuiltinESMExports();
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const output = [];
	const running = runBash(new AutoBgState({}), "echo error >&2; exit 17", root, {
		timeout: 0.09,
		onData: (chunk) => output.push(chunk),
	});
	assert.equal(await closed.promise, 17);
	let finished = false;
	running.then(() => { finished = true; });
	t.mock.timers.tick(90);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(finished, false, "still draining output after the deadline");
	t.mock.timers.tick(10);
	const result = await running;
	assert.equal(result.exitCode, 17);
	assert.match(Buffer.concat(output).toString(), /error/);
});

async function detach(command) {
	const notices = [];
	const { promise: finished, resolve } = Promise.withResolvers();
	const messages = [];
	const state = new AutoBgState({
		sendUserMessage(text) {
			messages.push(text);
			if (text.includes("Background command finished")) resolve(text);
		},
	});
	state.uiContext = { ui: { notify: (text, kind) => notices.push([text, kind]) } };
	const controller = new AbortController();
	let result = "";
	const { exitCode } = await runBash(state, command, root, {
		timeout: 0.1,
		onData: (data) => { result += data; },
		signal: controller.signal,
		env: { ...process.env, PI_SESSION_ID: "owner" },
	});
	controller.abort(); // A late Esc must leave the detached command alone.
	assert.equal(exitCode, 0);
	const id = /task id: (\S+)/.exec(result)?.[1];
	assert.ok(id && listBackgroundTasks(state).includes(id));
	const message = await finished;
	assert.equal(listBackgroundTasks(state), "No backgrounded commands running.");
	const status = JSON.parse(await readFile(join(root, id + ".json"), "utf8"));
	assert.equal(status.owner, "owner");
	assert.equal(status.done, 1);
	return { id, message, messages, notices, result };
}

test("a short explicit timeout hands off both output streams and the real exit code", { timeout: 5000 }, async () => {
	const { id, message, result } = await detach("echo before; sleep 0.4; echo after; echo warning >&2; exit 9");
	assert.match(result, /before/);
	assert.doesNotMatch(result, /after\n|warning/);
	assert.match(message, /exit 9/);
	const log = await readFile(join(root, "logs", id + ".log"), "utf8");
	assert.match(log, /after/);
	assert.match(log, /warning/);
	assert.doesNotMatch(log, /before/);
});

test("the output tail wraps across chunks and keeps the end of oversized writes", () => {
	const tail = new OutputTail(4);
	let all = "";
	for (const text of ["ab", "cd", "ef", "g", "hijklmn", "op", "qrst", "u"]) {
		all += text;
		tail.append(Buffer.from(text));
		assert.equal(tail.total, all.length);
		assert.equal(tail.bytes().toString(), all.slice(-4));
	}
});

test("a capped log keeps the first and last output within one budget", { timeout: 10000 }, async () => {
	// 4 MiB overflows the pipe buffer: a command that stopped being read would never exit.
	const { id, message, messages, notices, result } = await detach(
		"sleep 0.3; echo START; yes autobg-cap | head -c 4194304; echo FINAL-ERROR; exit 5",
	);
	assert.match(message, /exit 5/);
	const log = await readFile(join(root, "logs", id + ".log"), "utf8");
	assert.equal(Buffer.byteLength(log), 1024);
	assert.match(log, /^START\n/);
	assert.equal(log.match(/\[autobg\] log truncated/g)?.length, 1);
	assert.match(log, /FINAL-ERROR\n$/);
	assert.match(message, /output tail:\n.*FINAL-ERROR/s);
	assert.match(message, /log truncated at 1 KiB/);
	assert.doesNotMatch(result + message, /full log/);
	assert.equal(notices.filter(([text]) => text.includes("log truncated")).length, 1);
	assert.equal(messages.join("").match(/Capturing recent output/g)?.length, 1);
});

test("an exact fit stays intact and unmarked", { timeout: 5000 }, async () => {
	const { id, message, notices } = await detach("sleep 0.3; printf '%01024d' 0");
	assert.equal(await readFile(join(root, "logs", id + ".log"), "utf8"), "0".repeat(1024));
	assert.doesNotMatch(message + notices.join(""), /log truncated/);
});

test("a late overflow preserves UTF-8 on both sides of the marker", { timeout: 6000 }, async () => {
	// Force a split in both the first and last 484 bytes at a 1 KiB limit.
	const text = "汉".repeat(341);
	const { id, message } = await detach(`sleep 0.3; printf '%s' '${text}a'; sleep 0.2; printf '%s' '${text}'`);
	const log = await readFile(join(root, "logs", id + ".log"), "utf8");
	assert.ok(Buffer.byteLength(log) <= 1024);
	assert.match(log, /^汉+\n\[autobg\] log truncated[^\n]+\n汉+$/);
	assert.doesNotMatch(message, /\uFFFD/);
});

test("cleanup respects an active writer after status removal and session shutdown", { timeout: 8000 }, async () => {
	const first = openSession("writer");
	const id = await first.run("sleep 0.5; printf '%02048d' 0; sleep 2; echo LAST");
	const log = join(root, "logs", id + ".log");
	first.close();
	await rm(join(root, id + ".json"));
	await waitForFile(log, /log truncated/);
	await utimes(log, 1, 1);
	const other = new AutoBgState({});
	await scanBgArtifacts(Date.now(), other);
	assert.ok((await stat(log)).size > 0);
	await waitForFile(log, /LAST\n$/);
	assert.deepEqual(first.messages, []);
	assert.deepEqual(first.notices, []);
	await utimes(log, 1, 1);
	await scanBgArtifacts(Date.now(), other);
	await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("a descendant can finish the capped log after the shell exits", { timeout: 9000 }, async () => {
	// Hold the pipe past the exit grace period, with a bounded fallback if the test fails.
	const { id, message, messages } = await detach(
		"sleep 0.3; printf '%02048d' 0; echo SHELL; " +
		"(for i in {1..50}; do test -f release && break; sleep 0.1; done; echo CHILD) & exit 5",
	);
	const log = join(root, "logs", id + ".log");
	assert.match(message, /exit 5/);
	assert.match(message, /output tail:.*SHELL/s);
	assert.doesNotMatch(message, /output tail:.*CHILD/s);
	await utimes(log, 1, 1);
	await scanBgArtifacts();
	assert.ok((await stat(log)).size <= 1024);
	await writeFile(join(root, "release"), "");
	await waitForFile(log, /CHILD\n$/);
	assert.ok((await stat(log)).size <= 1024);
	assert.equal(messages.join("").match(/Background command finished/g)?.length, 1);
});

async function waitForFile(file, pattern) {
	for (let i = 0; i < 100; i++) {
		try {
			if (pattern.test(await readFile(file, "utf8"))) return;
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		await sleep(40);
	}
	assert.fail(`${file} never matched ${pattern}`);
}

test("switching sessions hides old tasks and their output but preserves their results", { timeout: 6000 }, async () => {
	const first = openSession("first");
	const id = await first.run("sleep 0.5; echo private-output; exit 7");
	assert.ok((await first.list()).includes(id));
	first.close();
	const second = openSession("second");
	const listing = await second.list();
	const file = join(root, id + ".json");
	let status;
	for (let i = 0; i < 80; i++) {
		await sleep(50);
		status = JSON.parse(await readFile(file, "utf8"));
		if (status.done === 1) break;
	}
	await sleep(150); // Allow the 100 ms notification window to close.
	second.close();
	assert.equal(status.owner, "first");
	assert.match(status.note, /exit 7/);
	assert.match(await readFile(join(root, "logs", id + ".log"), "utf8"), /private-output/);
	assert.equal(listing, "No backgrounded commands running.");
	assert.deepEqual(first.messages, []);
	assert.deepEqual(second.messages, []);
});

test("parallel sessions keep separate bash tasks, owners and output", { timeout: 6000 }, async (t) => {
	const first = openSession("first");
	t.after(first.close);
	const before = await first.run("sleep 0.6; echo before");
	const second = openSession("second");
	t.after(second.close);
	const [a, b] = await Promise.all([
		first.run("sleep 0.5; echo only-A"),
		second.run("sleep 0.5; echo only-B"),
	]);
	const firstList = await first.list();
	const secondList = await second.list();
	assert.ok(firstList.includes(before) && firstList.includes(a) && !firstList.includes(b));
	assert.ok(secondList.includes(b) && !secondList.includes(before) && !secondList.includes(a));

	for (let i = 0; i < 80; i++) {
		if (first.messages.join("").includes(a) && second.messages.join("").includes(b)) break;
		await sleep(50);
	}
	for (const [id, owner] of [[before, "first"], [a, "first"], [b, "second"]]) {
		const status = JSON.parse(await readFile(join(root, id + ".json"), "utf8"));
		assert.equal(status.owner, owner);
	}
	const fromFirst = first.messages.join("\n");
	const fromSecond = second.messages.join("\n");
	assert.ok(fromFirst.includes(before) && fromFirst.includes("only-A"));
	assert.ok(fromSecond.includes("only-B"));
	assert.ok(!fromFirst.includes("only-B") && !fromSecond.includes("only-A") && !fromSecond.includes(before));
});

test("clearing a live task removes its status through refresh and exit", { timeout: 20000 }, async t => {
	const session = openSession("clear");
	t.after(session.close);
	const id = await session.run("sleep 12; echo still-running");
	const file = join(root, id + ".json");
	assert.equal(JSON.parse(await readFile(file, "utf8")).owner, "clear");
	const { default: register } = await import("../taskwatcher.ts");
	let command;
	register({ on() {}, registerTool() {}, registerCommand(_name, def) { command = def; } });
	await command.handler("clear", { ui: { notify() {}, setStatus() {}, theme: {} } });
	await assert.rejects(readFile(file), { code: "ENOENT" });
	await sleep(10500);
	assert.ok((await session.list()).includes(id));
	await assert.rejects(readFile(file), { code: "ENOENT" });
	for (let i = 0; i < 100 && !session.messages.length; i++) await sleep(50);
	assert.match(session.messages.join(""), /exit 0/);
	assert.match(await readFile(join(root, "logs", id + ".log"), "utf8"), /still-running/);
	await assert.rejects(readFile(file), { code: "ENOENT" });
});

test("a finishing command waits for an ownership change before writing", { timeout: 5000 }, async t => {
	const { withTaskLock, statusPath } = await import("../task-files.ts");
	const session = openSession("first");
	t.after(session.close);
	const id = await session.run("sleep 0.4");
	const file = statusPath(id);
	await withTaskLock(id, async () => {
		// Wait for the exit handler to try to acquire the same lock.
		let waiting = false;
		for (let i = 0; i < 200; i++) {
			waiting = (await readdir(root)).some(name => name.startsWith(".task-lock-"));
			if (waiting) break;
			await sleep(10);
		}
		assert.ok(waiting, "the exit handler did not wait for the lock");
		const status = JSON.parse(await readFile(file, "utf8"));
		assert.equal(status.done, 0);
		await writeFile(file, JSON.stringify({ ...status, owner: "second", extra: 42 }));
	});
	for (let i = 0; i < 40 && !session.messages.length; i++) await sleep(50);
	const status = JSON.parse(await readFile(file, "utf8"));
	assert.deepEqual([status.done, status.owner, status.extra], [1, "second", 42]);
});

test("a busy final write retries after notifying the session", { timeout: 6000 }, async t => {
	const { withTaskLock, statusPath } = await import("../task-files.ts");
	const session = openSession("retry");
	t.after(session.close);
	const id = await session.run("sleep 0.4; exit 7");
	const file = statusPath(id);
	const read = async () => JSON.parse(await readFile(file, "utf8"));
	await withTaskLock(id, async () => {
		// Hold the lock until the first write times out and the exit message arrives.
		for (let i = 0; i < 60 && !session.messages.length; i++) await sleep(50);
		assert.match(session.messages.join(""), /exit 7/);
		const status = await read();
		assert.equal(status.done, 0);
		await writeFile(file, JSON.stringify({ ...status, owner: "second" }));
	});
	for (let i = 0; i < 40 && !(await read()).done; i++) await sleep(50);
	const final = await read();
	assert.equal(final.done, 1, JSON.stringify(session.notices));
	assert.equal(final.owner, "second");
	assert.match(final.note, /exit 7/);
	assert.equal(session.messages.length, 1);
	assert.doesNotMatch(session.notices.join(""), /cannot update/);
});

test("a busy final write warns and stops if the retry also times out", { timeout: 7000 }, async t => {
	const { withTaskLock, statusPath } = await import("../task-files.ts");
	const session = openSession("busy");
	t.after(session.close);
	const id = await session.run("sleep 0.4");
	const warnings = () => session.notices.filter(text => text.includes("cannot update " + id));
	await withTaskLock(id, async () => {
		for (let i = 0; i < 80 && !warnings().length; i++) await sleep(50);
		assert.equal(warnings().length, 1);
		assert.match(warnings()[0], /busy/);
		assert.equal(session.messages.length, 1);
	});
	await sleep(1300);
	assert.equal(JSON.parse(await readFile(statusPath(id), "utf8")).done, 0);
	assert.equal(warnings().length, 1);
	assert.equal(session.messages.length, 1);
});

test("a failed log directory is announced and the shell still completes", { timeout: 5000 }, async () => {
	await rm(join(root, "logs"), { recursive: true, force: true });
	await writeFile(join(root, "logs"), "not a directory");
	const { notices, message } = await detach("sleep 0.3; yes flood | head -c 262144; echo done");
	assert.ok(notices.some(([text, kind]) => kind === "error" && text.includes("cannot create")));
	assert.match(message, /exit 0/);
	assert.match(message, /log unreadable/);
	assert.match(message, /output tail:.*done/s);
});

test("cleanup recovers the log lock of a crashed writer", async () => {
	const logs = join(root, "logs");
	await rm(logs, { recursive: true, force: true });
	await mkdir(logs);
	const file = join(logs, "abandoned.log");
	await writeFile(file, "old");
	await utimes(file, 1, 1);
	const script = `
		import { withLogLock } from ${JSON.stringify(new URL("../task-files.ts", import.meta.url).href)};
		await withLogLock(process.argv[1], async () => process.exit(42));
	`;
	const child = childProcess.spawnSync(process.execPath, ["--input-type=module", "-e", script, file], { encoding: "utf8" });
	assert.equal(child.status, 42, child.stderr);
	assert.equal((await scanBgArtifacts()).logs, 1);
	assert.deepEqual(await readdir(logs), []);
});

test("cleanup warns once for repeated failures and preserves unrelated files", async () => {
	const warnings = [];
	const state = new AutoBgState({});
	state.uiContext = { ui: { notify: text => warnings.push(text) } };
	const logs = join(root, "logs");
	await rm(logs, { recursive: true, force: true });
	await writeFile(logs, "not a directory");
	for (let i = 0; i < 4; i++) await scanBgArtifacts(Date.now(), state);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /artifact sweep keeps failing/);

	await rm(logs);
	await mkdir(logs);
	const old = { kind: "bg", done: 1, total: 1, updated: 1 };
	await writeFile(join(root, "bg-complete.json"), JSON.stringify(old));
	await writeFile(join(root, "bg-running.json"), JSON.stringify({ ...old, done: 0 }));
	await writeFile(join(root, "bg-foreign.json"), JSON.stringify({ ...old, kind: "other" }));
	await writeFile(join(root, "bg-partial.json"), "{");
	await writeFile(join(logs, "old.log"), "old");
	await utimes(join(logs, "old.log"), 1, 1);
	assert.deepEqual(await scanBgArtifacts(Date.now(), state), { status: 1, logs: 1 });
	await assert.rejects(readFile(join(root, "bg-complete.json")), { code: "ENOENT" });
	for (const name of ["bg-running.json", "bg-foreign.json", "bg-partial.json"]) {
		assert.ok((await readFile(join(root, name))).length);
	}
});

// pi imports a fresh copy of the module on /reload, so the copies share no module variables.
const reloaded = async (copy) => (await import(`../autobg.ts?copy=${copy}`)).default;
const finished = (session, id) => session.messages.filter((text) => text.includes(`[${id}] Background command finished`));

async function waitForCompletion(id) {
	await waitForFile(join(root, id + ".json"), /"done":1/);
	// The final write becomes visible before the writer releases its lock and queues the notice.
	await sleep(150);
}

// Hold a batch long enough to inspect it, even on slow Git Bash startups.
function extendBatchWindow(t) {
	const previous = process.env.PI_AUTOBG_WAKE_BATCH_MS;
	process.env.PI_AUTOBG_WAKE_BATCH_MS = "30000";
	const restore = () => { process.env.PI_AUTOBG_WAKE_BATCH_MS = previous; };
	t.after(restore);
	return restore;
}

async function startOfflineSession(t, extensions, { firstCommand, bind = true, sessionManager, sessionStartEvent } = {}) {
	// Keep pi's sendUserMessage and tool dispatch intact. Only the model runs offline.
	const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } =
		await import("@earendil-works/pi-coding-agent");
	const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai/providers/faux");
	const modelRuntime = await ModelRuntime.create({
		authPath: join(root, "auth.json"), modelsPath: null, modelsStorePath: join(root, "models"),
		allowModelNetwork: false, refreshOnCreate: false,
	});
	const faux = fauxProvider();
	const commands = [firstCommand, { command: "echo reloaded" }].filter(Boolean);
	faux.setResponses(commands.flatMap(args => [
		fauxAssistantMessage(fauxToolCall("bash", args), { stopReason: "toolUse" }), fauxAssistantMessage("done"),
	]));
	modelRuntime.registerNativeProvider(faux.provider);
	const options = { cwd: root, agentDir: root, settingsManager: SettingsManager.inMemory() };
	const resourceLoader = new DefaultResourceLoader({
		...options, ...extensions,
		noExtensions: true, noThemes: true, noSkills: true, noPromptTemplates: true, noContextFiles: true,
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	const { session } = await createAgentSession({
		...options, resourceLoader, modelRuntime, model: faux.getModel(),
		sessionManager: sessionManager ?? SessionManager.inMemory(root), sessionStartEvent, tools: ["bash"],
	});
	t.after(() => session.dispose());
	const errors = [];
	if (bind) await session.bindExtensions({ onError: event => errors.push(event.error) });
	return { session, faux, errors, services: { ...options, modelRuntime, resourceLoader } };
}

async function startOfflineCommand(t, extensions) {
	const run = await startOfflineSession(t, extensions);
	return { ...run, id: await launchCommand(run.session) };
}

async function launchCommand(session) {
	const bash = session.extensionRunner.getToolDefinition("bash");
	const result = await bash.execute("probe", { command: "sleep 0.5; echo ready; exit 8", timeout: 0.1 });
	const id = /task id: (\S+)/.exec(result.content[0].text)?.[1];
	assert.ok(id);
	return id;
}

async function offlineRuntime(t, { session, faux, services }) {
	const { AgentSessionRuntime, createAgentSession, DefaultResourceLoader } =
		await import("@earendil-works/pi-coding-agent");
	return new AgentSessionRuntime(session, services, async ({ sessionManager }) => {
		const resourceLoader = new DefaultResourceLoader({
			...services, noExtensions: true, noThemes: true, noSkills: true, noPromptTemplates: true, noContextFiles: true,
		});
		await resourceLoader.reload();
		const next = await createAgentSession({ ...services, resourceLoader, sessionManager, model: faux.getModel() });
		t.after(() => next.session.dispose());
		return { ...next, services: { ...services, resourceLoader }, diagnostics: [] };
	});
}

async function assertReloadedTool({ session, faux, errors, id }) {
	for (let i = 0; i < 100 && !faux.state.callCount; i++) await sleep(40);
	await session.waitForIdle();
	const tool = session.messages.find(m => m.role === "toolResult");
	assert.equal(tool?.isError, false, tool?.content[0]?.text);
	assert.equal(tool.content[0].text.trim(), "reloaded");
	const prompts = session.messages.filter(m => m.role === "user");
	assert.equal(prompts.length, 1);
	assert.ok(prompts[0].content[0].text.includes(`[${id}] Background command finished: exit 8`));
	assert.deepEqual(errors, []);
}

function pauseOnce() {
	const entered = Promise.withResolvers();
	const release = Promise.withResolvers();
	let paused = false;
	return {
		entered: entered.promise, release: release.resolve,
		pause() {
			if (paused) return;
			paused = true;
			entered.resolve();
			return release.promise;
		},
	};
}

test("/reload lets the new runner handle the first tool call from a pending notice", { timeout: 15000 }, async t => {
	const restoreWindow = extendBatchWindow(t);
	const run = await startOfflineCommand(t, {
		additionalExtensionPaths: [fileURLToPath(new URL("../autobg.ts", import.meta.url))],
	});
	await waitForCompletion(run.id);
	assert.equal(run.faux.state.callCount, 0);
	restoreWindow();
	await run.session.reload();
	await assertReloadedTool(run);
});

for (const scenario of ["running command", "new command", "concurrent reloads", "command name conflict"]) {
	test(`unbound SDK sessions report commands after reload (${scenario})`, { timeout: 15000 }, async t => {
		const duplicate = pi => { pi.registerCommand("autobg", { handler: async () => {} }); };
		const run = await startOfflineSession(t, {
			additionalExtensionPaths: [fileURLToPath(new URL("../autobg.ts", import.meta.url))],
			extensionFactories: scenario === "command name conflict" ? [duplicate] : [],
		}, { bind: false });
		if (scenario === "new command") {
			await run.session.extensionRunner.getToolDefinition("bash").execute("first", { command: "echo ready" });
			await run.session.reload();
		}
		const id = await launchCommand(run.session);
		if (scenario === "concurrent reloads") await Promise.all([run.session.reload(), run.session.reload()]);
		else if (scenario !== "new command") await run.session.reload();
		await waitForCompletion(id);
		await assertReloadedTool({ ...run, id });
	});
}

test("a late startup callback cannot close the reloaded runner's session", { timeout: 15000 }, async t => {
	let run;
	const early = pi => {
		pi.on("session_start", async event => {
			if (event.reason !== "startup") return;
			await run.session.extensionRunner.getToolDefinition("bash").execute("first", { command: "echo ready" });
			await run.session.reload();
		});
	};
	run = await startOfflineSession(t, { extensionFactories: [early, autobg] }, { bind: false });
	await run.session.bindExtensions({ onError: event => run.errors.push(event.error) });
	const id = await launchCommand(run.session);
	await waitForCompletion(id);
	await assertReloadedTool({ ...run, id });
});

test("startup ending during shutdown cannot release a reload's held notices", { timeout: 15000 }, async t => {
	const start = pauseOnce(), close = pauseOnce(), finish = pauseOnce();
	let run, id;
	const early = pi => {
		pi.on("session_start", async event => {
			if (event.reason !== "startup") return;
			id = await launchCommand(run.session);
			await start.pause();
		});
		pi.on("session_shutdown", () => close.pause());
	};
	const late = pi => { pi.on("session_start", event => event.reason === "reload" ? finish.pause() : undefined); };
	run = await startOfflineSession(t, { extensionFactories: [early, autobg, late] }, { bind: false });
	const binding = run.session.bindExtensions({ onError: event => run.errors.push(event.error) });
	await start.entered;
	const reloading = run.session.reload();
	try {
		await close.entered;
		start.release();
		await binding;
		close.release();
		await finish.entered;
		await waitForCompletion(id);
		await sleep(200);
		assert.equal(run.faux.state.callCount, 0);
	} finally {
		start.release();
		close.release();
		finish.release();
		await reloading;
	}
	await assertReloadedTool({ ...run, id });
});

test("a failed startup hook leaves a usable runner for subsequent SDK commands", { timeout: 15000 }, async t => {
	const run = await startOfflineSession(t, { extensionFactories: [autobg] });
	await assert.rejects(run.session.reload({ beforeSessionStart() { throw new Error("setup failed"); } }), /setup failed/);
	const id = await launchCommand(run.session);
	await waitForCompletion(id);
	await assertReloadedTool({ ...run, id });
});

test("SDK observers preserve other wrappers and restore the prototypes", async t => {
	const { AgentSession, ExtensionRunner } = await import("@earendil-works/pi-coding-agent");
	const { getActiveToolNames } = AgentSession.prototype;
	const { hasUI } = ExtensionRunner.prototype;
	const { session } = await startOfflineSession(t, { extensionFactories: [autobg] }, { bind: false });
	const reload = session.reload.bind(session);
	const previous = options => reload(options);
	session.reload = previous;
	await session.bindExtensions({});
	const first = session.extensionRunner;
	await session.reload();
	assert.equal(Object.hasOwn(first, "emit"), false);
	assert.equal(AgentSession.prototype.getActiveToolNames, getActiveToolNames);
	assert.equal(ExtensionRunner.prototype.hasUI, hasUI);
	const dispose = session.dispose;
	const later = () => dispose();
	session.dispose = later;
	session.dispose();
	assert.equal(session.dispose, later);
	assert.equal(session.reload, previous);
	assert.equal(Object.hasOwn(session.extensionRunner, "emit"), false);
});

test("a late reload cannot claim a fork's command through its reused session manager", { timeout: 15000 }, async t => {
	const { AgentSessionRuntime } = await import("@earendil-works/pi-coding-agent");
	const loading = pauseOnce(), starting = pauseOnce();
	let loaded = false, fork;
	const slowLoad = async () => {
		if (loaded) await loading.pause();
		loaded = true;
	};
	const slowStart = pi => { pi.on("session_start", event => event.reason === "reload" ? starting.pause() : undefined); };
	const old = await startOfflineSession(t, { extensionFactories: [slowLoad, autobg] });
	const runtime = new AgentSessionRuntime(old.session, old.services, async options => {
		fork = await startOfflineSession(t, { extensionFactories: [autobg, slowStart] }, options);
		return { ...fork, diagnostics: [] };
	});
	const manager = old.session.sessionManager;
	const entryId = manager.appendMessage({ role: "user", content: "fork here", timestamp: Date.now() });
	const firstReload = old.session.reload();
	let id, forkReload;
	try {
		await loading.entered;
		assert.equal((await runtime.fork(entryId)).cancelled, false);
		assert.equal(fork.session.sessionManager, manager); // In-memory forks reuse the manager.
		id = await launchCommand(fork.session);
		forkReload = fork.session.reload();
		await starting.entered;
		await waitForCompletion(id);
	} finally {
		loading.release();
		await firstReload;
		starting.release();
		await forkReload;
	}
	await sleep(300);
	assert.equal(old.faux.state.callCount, 0);
	assert.deepEqual(old.errors, []);
	await assertReloadedTool({ ...fork, id });
});

test("/reload holds a completion while another extension is still shutting down", { timeout: 15000 }, async t => {
	const gate = Promise.withResolvers();
	const slow = pi => { pi.on("session_shutdown", () => gate.promise); };
	const run = await startOfflineCommand(t, { extensionFactories: [slow, autobg] });
	const reloading = run.session.reload();
	try {
		await waitForCompletion(run.id);
		await sleep(200); // Even the batch timer would have fired by now.
		assert.equal(run.faux.state.callCount, 0);
	} finally {
		gate.resolve();
		await reloading;
	}
	await assertReloadedTool(run);
});

for (const [reason, phase] of [["new", "shutdown"], ["quit", "loading"], ["new", "startup"], ["dispose", "shutdown"]]) {
	test(`${reason} during /reload (${phase}) prevents late delivery`, { timeout: 15000 }, async t => {
		const { pause, entered, release } = pauseOnce();
		// pi invalidates the old context before loading, then installs a runner before session_start.
		let loaded = false;
		const slow = async pi => {
			if (loaded && phase === "loading") await pause();
			loaded = true;
			pi.on("session_shutdown", event => {
				if (phase === "shutdown" && event.reason === "reload") return pause();
			});
		};
		const run = await startOfflineCommand(t, { extensionFactories: [slow, autobg] });
		const { session, faux, errors, id } = run;
		const runtime = await offlineRuntime(t, run);
		const reloading = session.reload({ beforeSessionStart: phase === "startup" ? pause : undefined });
		try {
			await entered;
			await waitForCompletion(id);
			if (reason === "new") {
				assert.equal((await runtime.newSession()).cancelled, false);
				assert.notEqual(runtime.session, session);
			} else if (reason === "quit") {
				await runtime.dispose();
			} else {
				session.dispose(); // Direct SDK disposal emits no shutdown event.
			}
			assert.equal(faux.state.callCount, 0);
		} finally {
			release();
			await reloading;
		}
		await sleep(300);
		assert.equal(faux.state.callCount, 0);
		assert.deepEqual(session.messages, []);
		assert.deepEqual(runtime.session.messages, []);
		assert.deepEqual(errors, []);
	});
}

for (const phase of ["no rebind", "rebind before startup", "rebind during startup"]) {
	test(`a reload waits for later extensions (${phase})`, { timeout: 15000 }, async t => {
		const start = pauseOnce();
		const slow = pi => { pi.on("session_start", event => event.reason === "reload" ? start.pause() : undefined); };
		const run = await startOfflineCommand(t, { extensionFactories: [autobg, slow] });
		const rebind = () => run.session.bindExtensions({});
		const reloading = run.session.reload({ beforeSessionStart: phase === "rebind before startup" ? rebind : undefined });
		try {
			await start.entered;
			await waitForCompletion(run.id);
			// bindExtensions emits another session_start with the original startup reason.
			if (phase === "rebind during startup") await rebind();
			await sleep(200);
			assert.equal(run.faux.state.callCount, 0);
		} finally {
			start.release();
			await reloading;
		}
		await assertReloadedTool(run);
	});
}

for (const action of ["reload", "switch"]) {
	test(`bash started by an earlier startup handler stays tracked across another ${action}`, { timeout: 15000 }, async t => {
		const start = pauseOnce(), close = pauseOnce();
		let prompted = false;
		const early = pi => {
			pi.on("session_start", event => {
				if (event.reason !== "reload" || prompted) return;
				prompted = true;
				pi.sendUserMessage("begin");
				return start.pause();
			});
			pi.on("session_shutdown", event => event.reason === "new" ? close.pause() : undefined);
		};
		const run = await startOfflineSession(t, { extensionFactories: [early, autobg] }, {
			firstCommand: { command: "sleep 1.5; echo early; exit 8", timeout: 0.1 },
		});
		const { session, faux, errors } = run;
		const reloading = session.reload();
		try {
			await start.entered;
			for (let i = 0; i < 100 && !faux.state.callCount; i++) await sleep(40);
			await session.waitForIdle();
			assert.equal(faux.state.callCount, 2);
		} finally {
			start.release();
			await reloading;
		}
		const tool = session.messages.find(m => m.role === "toolResult");
		const id = /task id: (\S+)/.exec(tool?.content[0]?.text)?.[1];
		assert.ok(id);
		let list;
		await session.extensionRunner.getCommand("autobg").handler("", { ui: { notify: text => { list = text; } } });
		if (action === "reload") {
			await session.reload();
			await waitForCompletion(id);
			await sleep(200);
			await session.waitForIdle();
			const prompts = session.messages.filter(m => m.role === "user");
			assert.equal(prompts.length, 2);
			assert.ok(prompts[1].content[0].text.includes(`[${id}] Background command finished`));
		} else {
			const runtime = await offlineRuntime(t, run);
			const replacing = runtime.newSession();
			try {
				await close.entered;
				await waitForCompletion(id);
				await sleep(200);
				assert.equal(faux.state.callCount, 2);
			} finally {
				close.release();
				assert.equal((await replacing).cancelled, false);
			}
		}
		assert.ok(list.includes(id), list);
		assert.deepEqual(errors, []);
	});
}

test("a switch that starts before autobg's reload handler cancels the handoff immediately", { timeout: 15000 }, async t => {
	const start = pauseOnce(), close = pauseOnce();
	const slow = pi => {
		pi.on("session_start", event => event.reason === "reload" ? start.pause() : undefined);
		pi.on("session_shutdown", event => event.reason === "new" ? close.pause() : undefined);
	};
	const run = await startOfflineCommand(t, { extensionFactories: [slow, autobg] });
	const runtime = await offlineRuntime(t, run);
	const reloading = run.session.reload();
	await start.entered;
	await waitForCompletion(run.id);
	const replacing = runtime.newSession();
	try {
		await close.entered;
		start.release();
		await reloading;
		await sleep(300);
		assert.equal(run.faux.state.callCount, 0);
	} finally {
		start.release();
		close.release();
		await reloading;
		assert.equal((await replacing).cancelled, false);
	}
	assert.deepEqual(run.session.messages, []);
	assert.deepEqual(runtime.session.messages, []);
	assert.deepEqual(run.errors, []);
});

for (const outcome of ["deliver", "switch", "load failure", "late shutdown", "failed startup"]) {
	test(`overlapping reloads leave one owner of the batch (${outcome})`, { timeout: 15000 }, async t => {
		const first = pauseOnce();
		const slow = pi => {
			pi.on("session_shutdown", event => event.reason === "reload" ? first.pause() : undefined);
		};
		const run = await startOfflineCommand(t, { extensionFactories: [slow, autobg] });
		const { session, faux, services } = run;
		const reloading = session.reload();
		let intermediate;
		try {
			await first.entered;
			await waitForCompletion(run.id);
			// Both calls started on the same runner.
			if (outcome === "failed startup") {
				const fail = () => { throw new Error("setup failed"); };
				await assert.rejects(session.reload({ beforeSessionStart: fail }), /setup failed/);
			} else {
				await session.reload();
			}
			intermediate = session.extensionRunner;
			await sleep(200);
			assert.equal(faux.state.callCount, 0);
		} finally {
			if (outcome === "load failure") {
				t.mock.method(services.resourceLoader, "reload", async () => { throw new Error("load failed"); });
			}
			first.release();
			if (outcome === "load failure") await assert.rejects(reloading, /load failed/);
			else await reloading;
		}
		if (outcome === "late shutdown" || outcome === "failed startup") {
			// Neither a deferred nor a failed startup owns the next handoff.
			assert.notEqual(intermediate, session.extensionRunner);
			await session.reload({
				beforeSessionStart: () => intermediate.emit({ type: "session_shutdown", reason: "quit" }),
			});
		}
		if (outcome !== "switch") return assertReloadedTool(run);
		const runtime = await offlineRuntime(t, run);
		assert.equal((await runtime.newSession()).cancelled, false);
		await sleep(300);
		assert.equal(faux.state.callCount, 0);
		assert.deepEqual(session.messages, []);
		assert.deepEqual(runtime.session.messages, []);
		assert.deepEqual(run.errors, []);
	});
}

test("a second reload during startup keeps the original command and sends exactly once", { timeout: 15000 }, async t => {
	const start = pauseOnce();
	const slow = pi => {
		pi.on("session_start", event => event.reason === "reload" ? start.pause() : undefined);
	};
	const run = await startOfflineCommand(t, { extensionFactories: [slow, autobg] });
	const reloading = run.session.reload();
	try {
		await start.entered;
		await waitForCompletion(run.id);
		await run.session.reload();
	} finally {
		start.release();
		await reloading;
	}
	await assertReloadedTool(run);
});

for (const reason of ["quit", "new", "resume", "fork"]) {
	test(`${reason} cancels pending notices inherited from /reload`, async () => {
		const before = openSession(reason);
		const id = await before.run("sleep 0.5; echo ready");
		before.close("reload");
		await waitForCompletion(id);
		const after = openSession(reason, { reloadedFrom: before });
		after.close(reason);
		await sleep(200); // Past the receiving session's 100 ms batch window.
		assert.deepEqual([...before.messages, ...after.messages], []);
	});
}

test("/reload applies the new batch window to new background commands", async t => {
	const before = openSession("reload-window");
	before.close("reload");
	extendBatchWindow(t);
	const after = openSession("reload-window", { load: await reloaded("window"), reloadedFrom: before });
	const id = await after.run("sleep 0.5; printf '%02100d' 1; echo ready");
	await waitForCompletion(id);
	assert.equal(after.messages.length, 0);
	after.endTurnWithPendingMessages();
	after.close();
	assert.equal(after.messages.length, 1);
	assert.match(after.messages[0], /2 notices/);
	assert.equal(finished(after, id).length, 1);
});

test("/reload keeps pending notices ahead of completions during the handoff", async t => {
	extendBatchWindow(t);
	const before = openSession("reload-order", { load: await reloaded("order") });
	const first = await before.run("sleep 0.5; echo first");
	await waitForCompletion(first);
	const second = await before.run("sleep 0.5; echo second");
	before.close("reload");
	await waitForCompletion(second);
	assert.deepEqual(before.messages, []);
	const after = openSession("reload-order", { reloadedFrom: before });
	after.endTurnWithPendingMessages();
	after.close();
	assert.equal(after.messages.length, 1);
	const [text] = after.messages;
	assert.match(text, /2 notices/);
	assert.deepEqual([...text.matchAll(/\[([^\]]+)\] Background command finished/g)].map(m => m[1]), [first, second]);
	assert.equal(text.match(/\(sent /g)?.length, 2);
});

test("/reload holds truncation warnings for the new UI and agent", async () => {
	const before = openSession("reload-ui");
	const id = await before.run("sleep 0.6; printf '%02100d' 1; echo LAST");
	before.close("reload");
	await waitForCompletion(id);
	const after = openSession("reload-ui", { load: await reloaded("ui"), reloadedFrom: before });
	after.endTurnWithPendingMessages();
	after.close();
	assert.deepEqual([...before.notices, ...before.messages], []);
	assert.equal(after.notices.filter(text => text.includes("log truncated")).length, 1);
	assert.equal(after.messages.join("").match(/Capturing recent output/g)?.length, 1);
	assert.equal(finished(after, id).length, 1);
	assert.match(after.messages.join(""), /output tail:.*LAST/s);
});

test("/reload splits held notices without losing or duplicating completions", async () => {
	const before = openSession("reload-size");
	// Git Bash can take longer to launch all six shells than the first one
	// takes to finish. Release their output only once the handoff has begun.
	const run = i => before.run(
		"for n in {1..100}; do " +
		`if test -f "$PI_TASK_STATUS_DIR/release-batch"; then printf '%02100d' ${i}; exit 0; fi; ` +
		"sleep 0.1; done; exit 1",
	);
	// Even if one launch fails, let every detached shell see the release
	// file and finish before the test directory is removed.
	const started = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => run(i)));
	before.close("reload");
	await writeFile(join(root, "release-batch"), "");
	const ids = started.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
	const completed = await Promise.allSettled(ids.map(waitForCompletion));
	const after = openSession("reload-size", { load: await reloaded("size"), reloadedFrom: before });
	after.endTurnWithPendingMessages();
	after.close();
	const failed = [...started, ...completed].find(result => result.status === "rejected");
	if (failed) throw failed.reason;
	assert.deepEqual(before.messages, []);
	assert.ok(after.messages.length > 1);
	assert.ok(after.messages.every(text => text.length <= 12_000), after.messages.map(text => text.length).join());
	const text = after.messages.join("\n");
	const warnings = [...text.matchAll(/\[autobg\] (\S+): log truncated at .*?Capturing recent output/g)];
	assert.deepEqual(warnings.map(match => match[1]).sort(), [...ids].sort());
	const completions = text.match(/Background command finished/g);
	assert.equal(completions?.length, ids.length);
	for (const id of ids) assert.equal(finished(after, id).length, 1);
});

test("a late /reload cannot deliver expired notices", async t => {
	const before = openSession("reload-timeout");
	const id = await before.run("sleep 0.5; echo expired");
	t.mock.timers.enable({ apis: ["setTimeout"] });
	before.close("reload");
	t.mock.timers.tick(60_001);
	t.mock.timers.reset();
	const after = openSession("reload-timeout", { load: await reloaded("late"), reloadedFrom: before });
	assert.equal(await after.list(), "No backgrounded commands running.");
	await waitForCompletion(id);
	after.close();
	assert.deepEqual([...before.messages, ...after.messages], []);
});

test("a command still running after /reload reports to the reloaded session", async () => {
	const before = openSession("reload-running");
	const id = await before.run("sleep 1.5; echo survived");
	before.close("reload");
	const between = openSession("reload-running", { load: await reloaded("running-1"), reloadedFrom: before });
	assert.match(await between.list(), new RegExp(id));
	between.close("reload");
	before.close("new"); // The previous owner's late shutdown must not cancel this handoff.
	const after = openSession("reload-running", { load: await reloaded("running-2"), reloadedFrom: between });
	before.close(); // A stale shutdown must not close the new owner's session.
	await sleep(2800);

	assert.equal(finished(after, id).length, 1);
	assert.match(after.messages.join(), /survived/);
	assert.deepEqual([...before.messages, ...between.messages], []);
	assert.equal(await after.list(), "No backgrounded commands running.");
	after.close();
});

test("a command that finishes during /reload reports once the session is back", async () => {
	const before = openSession("reload-gap");
	const id = await before.run("sleep 0.5; echo gap");
	before.close("reload");
	await sleep(1800);
	assert.deepEqual(before.messages, []);
	// Another live session on the same session file must not take over this one's commands.
	const twin = openSession("reload-gap");
	twin.close("reload");
	const other = openSession("reload-gap", { load: await reloaded("gap-other"), reloadedFrom: twin });
	const after = openSession("reload-gap", { load: await reloaded("gap"), reloadedFrom: before });
	await sleep(300);

	assert.equal(finished(after, id).length, 1);
	assert.deepEqual(other.messages, []);
	other.close();
	after.close();
});

test("quitting after /reload still silences the commands it took over", async () => {
	const before = openSession("reload-quit");
	await before.run("sleep 1; echo late");
	before.close("reload");
	const after = openSession("reload-quit", { load: await reloaded("quit"), reloadedFrom: before });
	after.close();
	await sleep(2000);
	assert.deepEqual([...before.messages, ...after.messages], []);
});
