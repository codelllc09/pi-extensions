// Fast checks for the handoff between the tool result and the shell's real exit.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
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
	PI_AUTOBG_CLEANUP: "0",
});
const { default: autobg, runBash, listBackgroundTasks, shellExitCode, scanBgArtifacts } = await import("../autobg.ts");

function startSession(notify) {
	const handlers = {};
	autobg({
		on: (name, handler) => { handlers[name] = handler; },
		registerTool() {},
		registerCommand() {},
	});
	return handlers.session_start({}, { ui: { notify }, sessionManager: { getSessionId: () => "session" } });
}

test("exit codes preserve failures and identify signals", () => {
	assert.equal(shellExitCode({ exitCode: 0 }), 0);
	assert.equal(shellExitCode({ exitCode: 23 }), 23);
	assert.equal(shellExitCode({ exitCode: null, signalCode: "SIGTERM" }), 128 + constants.signals.SIGTERM);
	assert.equal(shellExitCode({ exitCode: null, signalCode: null }), 1);
});

test("preflight failures never start a background task", async () => {
	const onData = () => assert.fail("unexpected output");
	await assert.rejects(runBash({}, "echo x", root, { onData, signal: AbortSignal.abort() }), /aborted/);
	await assert.rejects(runBash({}, "echo x", join(root, "absent"), { onData }), /Working directory/);
});

test("an exited shell keeps its status during the output grace period", async () => {
	const output = [];
	const result = await runBash({}, "echo error >&2; exit 17", root, {
		timeout: 0.09,
		onData: (chunk) => output.push(chunk),
	});
	assert.equal(result.exitCode, 17);
	assert.match(Buffer.concat(output).toString(), /error/);
});

async function detach(command) {
	const notices = [];
	await startSession((text, kind) => notices.push([text, kind]));
	const { promise: finished, resolve } = Promise.withResolvers();
	const pi = { sendUserMessage: resolve };
	const controller = new AbortController();
	let result = "";
	const { exitCode } = await runBash(pi, command, root, {
		timeout: 0.1,
		onData: (data) => { result += data; },
		signal: controller.signal,
		env: { ...process.env, PI_SESSION_ID: "owner" },
	});
	controller.abort(); // A late Esc must leave the detached command alone.
	assert.equal(exitCode, 0);
	const id = /task id: (\S+)/.exec(result)?.[1];
	assert.ok(id && listBackgroundTasks().includes(id));
	const message = await finished;
	assert.equal(listBackgroundTasks(), "No backgrounded commands running.");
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
	// pi can reuse the same module when creating a new session in this directory.
	const messages = [];
	function openSession(id) {
		const handlers = {};
		const pi = {
			on(name, handler) { handlers[name] = handler; },
			registerTool() {}, registerCommand() {},
			sendUserMessage(text) { messages.push([id, text]); },
		};
		autobg(pi);
		handlers.session_start({}, { sessionManager: { getSessionId: () => id }, ui: { notify() {} } });
		return { pi, close: handlers.session_shutdown };
	}

	const first = openSession("first");
	let notice = "";
	await runBash(first.pi, "sleep 0.5; echo private-output; exit 7", root, {
		timeout: 0.1, onData: (chunk) => { notice += chunk; },
	});
	const id = /task id: (\S+)/.exec(notice)?.[1];
	assert.ok(id && listBackgroundTasks().includes(id));
	first.close();
	const second = openSession("second");
	const listing = listBackgroundTasks();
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
	assert.deepEqual(messages, []);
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
	await startSession((text) => warnings.push(text));
	const logs = join(root, "logs");
	await rm(logs, { recursive: true, force: true });
	await writeFile(logs, "not a directory");
	for (let i = 0; i < 4; i++) await scanBgArtifacts();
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
	assert.deepEqual(await scanBgArtifacts(), { status: 1, logs: 1 });
	await assert.rejects(readFile(join(root, "bg-complete.json")), { code: "ENOENT" });
	for (const name of ["bg-running.json", "bg-foreign.json", "bg-partial.json"]) {
		assert.ok((await readFile(join(root, name))).length);
	}
});
