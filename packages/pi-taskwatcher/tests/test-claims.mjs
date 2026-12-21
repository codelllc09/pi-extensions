// Race two sessions against one status file, first in one process and then in two.
import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const PYTHON = process.platform === "win32" ? "python" : "python3";
const worker = process.argv[2] === "--claim-worker";
const dir = worker ? process.env.PI_TASK_STATUS_DIR : await mkdtemp(join(tmpdir(), "pi-claims-"));
const file = join(dir, "job.json");
const lock = join(dir, ".task-job.lock");
Object.assign(process.env, {
	PI_TASK_STATUS_DIR: dir, PI_TASK_ISOLATION: "1", PI_TASK_WAKE: "1",
	PI_TASK_REFRESH_MS: "600000", PI_TASK_WAKE_MIN: "1",
});
const { default: register } = await import("../taskwatcher.ts");

async function openSession(id) {
	const handlers = {};
	const errors = [];
	let command, tool;
	let reminders = 0;
	const ctx = {
		sessionManager: { getSessionId: () => id },
		ui: {
			notify(text, level) { if (level === "error") errors.push(text); },
			setStatus() {}, theme: { fg: (_name, text) => text },
		},
	};
	register({
		on(name, handler) { handlers[name] = handler; },
		registerCommand(_name, def) { command = def; },
		registerTool(def) { tool = def; },
		sendUserMessage() { reminders++; },
	});
	handlers.session_start({}, ctx);
	await sleep(50); // Let the initial poll finish before creating a task.
	return async (mode, params = {}) => {
		errors.length = 0;
		reminders = 0;
		process.env.PI_TASK_SHOW_OWNERLESS = mode === "auto" ? "1" : "0";
		if (mode === "tool" || mode === "bump" || mode === "done") {
			const action = mode === "tool" ? "claim" : mode;
			const result = await tool.execute(action, { action, id: "job", ...params });
			if (result.isError) errors.push(result.content[0].text);
		} else {
			await command.handler(mode === "command" ? "claim job" : "", ctx);
		}
		return { id, reminders, error: errors[0] };
	};
}

if (worker) {
	const run = await openSession("B");
	process.on("message", async mode => process.send(await run(mode)));
	process.send("ready");
} else {
	const { test, after } = await import("node:test");
	after(() => rm(dir, { recursive: true, force: true }));
	const a = await openSession("A");
	const b = await openSession("B");
	let updated = Math.floor(Date.now() / 1000) - 600;
	const read = async () => JSON.parse(await readFile(file, "utf8"));
	const reset = () => writeFile(file, JSON.stringify({ id: "job", done: 1, total: 2, updated: --updated }));

	// A waiting writer keeps its private directory until it gets the lock.
	async function waitForWriter() {
		for (let i = 0; i < 50; i++) {
			if ((await readdir(dir)).some(name => name.startsWith(".task-lock-"))) return;
			await sleep(2);
		}
		assert.fail("expected a waiting writer");
	}

	async function race(other) {
		for (const mode of ["command", "tool", "auto"]) {
			for (let trial = 0; trial < 5; trial++) {
				await reset();
				const results = await Promise.all([a(mode), other(mode)]);
				const { owner } = await read();
				const winner = results.find(result => result.id === owner);
				const loser = results.find(result => result.id !== owner);
				assert.ok(winner, "the task has an owner");
				assert.equal(winner.error, undefined);
				assert.equal(winner.reminders, 1, "only the owner sends the reminder");
				assert.equal(loser.reminders, 0);
				if (mode === "auto") assert.equal(loser.error, undefined);
				else assert.match(loser.error, /belongs to another conversation/);
			}
		}
		assert.deepEqual(await readdir(dir), ["job.json"]);
	}

	test("simultaneous claims in one process", () => race(b));

	test("simultaneous claims in separate processes", { timeout: 15000 }, async () => {
		await rm(file, { force: true });
		const child = fork(import.meta.filename, ["--claim-worker"], { execArgv: [] });
		try {
			await once(child, "message");
			await race(async mode => {
				const reply = once(child, "message");
				child.send(mode);
				return (await reply)[0];
			});
		} finally {
			const exit = once(child, "exit");
			child.disconnect();
			await exit;
		}

		// Simulate a process exiting while it held the lock.
		await reset();
		await mkdir(lock);
		await writeFile(join(lock, "writer-" + child.pid), "");
		assert.equal((await a("tool")).error, undefined);
		assert.equal((await read()).owner, "A");
		assert.deepEqual(await readdir(dir), ["job.json"]);
	});

	test("a live writer keeps the lock and a waiting reminder rechecks progress", async () => {
		await reset();
		await mkdir(lock);
		await writeFile(join(lock, "writer-" + process.pid), "");
		const blocked = await a("command");
		assert.match(blocked.error, /busy/);
		assert.equal((await read()).owner, undefined);

		const waiting = b("auto");
		await waitForWriter();
		await writeFile(file, JSON.stringify({ id: "job", done: 2, total: 2, updated: updated + 1 }));
		await rm(lock, { recursive: true });
		const result = await waiting;
		assert.equal(result.error, undefined);
		assert.equal(result.reminders, 0);
		assert.equal((await read()).done, 2);
		assert.equal((await read()).owner, undefined);
	});

	test("a failed automatic claim warns without sending, then retries", async () => {
		await reset();
		const blocked = file + "." + process.pid + ".tmp";
		await mkdir(blocked);
		const failed = await a("auto");
		assert.match(failed.error, /cannot claim/);
		assert.equal(failed.reminders, 0);
		assert.equal((await read()).owner, undefined);
		await rm(blocked, { recursive: true });
		assert.equal((await a("auto")).reminders, 1);
		assert.equal((await read()).owner, "A");
	});

	for (const [done, total, afterBump, finalTotal] of [[11, 0, 12, 12], [7, 5, 7, 5], [4, 5, 5, 5]]) {
		test(`bump and done preserve CLI progress starting at ${done}/${total}`, async () => {
			await writeFile(file, JSON.stringify({ id: "job", owner: "A", done, total }));
			assert.equal((await a("bump")).error, undefined);
			const bumped = await read();
			assert.deepEqual([bumped.done, bumped.total], [afterBump, total]);
			assert.equal((await a("done")).error, undefined);
			const finished = await read();
			assert.deepEqual([finished.done, finished.total, finished.owner], [afterBump, finalTotal, "A"]);
		});
	}

	test("done needs a count or a total", async () => {
		const task = { id: "job", done: 0, total: 0 };
		await writeFile(file, JSON.stringify(task));
		assert.match((await a("done")).error, /total/);
		assert.deepEqual(await read(), task);
		assert.equal((await a("done", { total: 4 })).error, undefined);
		const finished = await read();
		assert.deepEqual([finished.done, finished.total], [4, 4]);
	});

	test("done assigns the creator only for a new task and accepts a new label", async () => {
		await rm(file, { force: true });
		assert.equal((await a("done", { total: 4, label: "New" })).error, undefined);
		const created = await read();
		assert.deepEqual([created.owner, created.label, created.done], ["A", "New", 4]);
		assert.equal((await b("done", { label: "Renamed" })).error, undefined);
		const renamed = await read();
		assert.deepEqual([renamed.owner, renamed.label], ["A", "Renamed"]);
		await reset();
		assert.equal((await a("done", { label: "Legacy" })).error, undefined);
		const legacy = await read();
		assert.deepEqual([legacy.owner, legacy.label], [undefined, "Legacy"]);
	});

	// Pause the real CLI after it reads the old count, before it saves the new one.
	const pauseBeforeSave = `
import task_status as cli
save = cli.save_progress
def pause(*args):
    print("ready", flush=True)
    input()
    save(*args)
cli.save_progress = pause
raise SystemExit(cli.main())
`;
	for (const mode of ["bump", "command", "done", "auto"]) {
		test(`CLI bump overlaps with ${mode}`, async () => {
			await writeFile(file, JSON.stringify({ id: "job", done: 10, total: 100, updated: --updated }));
			const cli = spawn(PYTHON, ["-B", "-c", pauseBeforeSave, "bump", "--id", "job", "-q"], {
				cwd: new URL("../scripts/", import.meta.url),
				stdio: ["pipe", "pipe", "inherit"],
			});
			const exit = once(cli, "exit");
			let waiting;
			try {
				await once(cli.stdout, "data", { signal: AbortSignal.timeout(5000) });
				waiting = a(mode);
				await waitForWriter();
			} finally {
				cli.stdin.end("\n");
				assert.equal((await exit)[0], 0);
			}
			const result = await waiting;
			assert.equal(result.error, undefined);
			assert.equal(result.reminders, 0);
			const task = await read();
			const expected = { bump: 12, command: 11, done: 100, auto: 11 };
			assert.equal(task.done, expected[mode]);
			assert.equal(task.owner, mode === "command" ? "A" : undefined);
			assert.deepEqual(await readdir(dir), ["job.json"]);
		});
	}
}
