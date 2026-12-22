// Fast checks for the handoff between the tool result and the shell's real exit.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir, constants } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const root = await mkdtemp(join(tmpdir(), "autobg-bash-"));
after(() => rm(root, { recursive: true, force: true }));
Object.assign(process.env, {
	PI_TASK_STATUS_DIR: root,
	PI_AUTOBG_DIR: join(root, "logs"),
	PI_AUTOBG_WAKE_BATCH_MS: "100",
	PI_AUTOBG_TOUCH_S: "10",
	PI_AUTOBG_CLEANUP: "0",
});
const { default: autobg, AutoBgState, runBash, listBackgroundTasks, shellExitCode, scanBgArtifacts, shellInvocation, silenceHint } = await import("../autobg.ts");

function openSession(id) {
	const handlers = {};
	const messages = [];
	const notices = [];
	let tool, list;
	const ctx = {
		sessionManager: { getSessionId: () => id },
		ui: { notify: message => notices.push(message) },
	};
	autobg({
		on(name, handler) { handlers[name] = handler; },
		registerTool(definition) { tool = definition; },
		registerCommand(_name, command) { list = command.handler; },
		sendUserMessage(text) { messages.push(text); },
	});
	handlers.session_start({}, ctx);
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
		close: handlers.session_shutdown,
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

test("silence hints use platform-specific inspect and kill commands", () => {
	assert.equal(
		silenceHint(4321, "/tmp/task.log", "linux"),
		"inspect the process (ps; the log at /tmp/task.log), " +
			"and if it is stuck, kill 4321 and proceed differently.",
	);
	assert.equal(
		silenceHint(4321, "C:\\tmp\\task.log", "win32"),
		"inspect the process (tasklist /FI \"PID eq 4321\"; the log at C:\\tmp\\task.log), " +
			"and if it is stuck, kill it with taskkill /PID 4321 /T /F and proceed differently.",
	);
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
	const state = new AutoBgState({ sendUserMessage: resolve });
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
	return { id, message, notices, result };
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
	const { notices, message } = await detach("sleep 0.3; echo done");
	assert.ok(notices.some(([text, kind]) => kind === "error" && text.includes("cannot create")));
	assert.match(message, /exit 0/);
	assert.match(message, /log unreadable/);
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
