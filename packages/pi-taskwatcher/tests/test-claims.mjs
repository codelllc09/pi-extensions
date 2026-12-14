// Race two sessions against one status file, first in one process and then in two.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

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
	return async mode => {
		errors.length = 0;
		reminders = 0;
		process.env.PI_TASK_SHOW_OWNERLESS = mode === "auto" ? "1" : "0";
		if (mode === "tool") {
			const result = await tool.execute("claim", { action: "claim", id: "job" });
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
		// The temporary lock directory appears after the poll read the old status.
		for (let i = 0; i < 50; i++) {
			if ((await readdir(dir)).some(name => name.startsWith(".task-lock-"))) break;
			await sleep(2);
		}
		assert.ok((await readdir(dir)).some(name => name.startsWith(".task-lock-")));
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
}
