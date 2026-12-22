// Exercise overlapping status scans and atomic writes in an isolated directory.
import { strict as assert } from "node:assert";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const dir = await fs.mkdtemp(join(tmpdir(), "task-refresh-"));
after(() => fs.rm(dir, { recursive: true, force: true }));
process.env.PI_TASK_STATUS_DIR = dir;
process.env.PI_TASK_ISOLATION = "1";
process.env.PI_TASK_WAKE = "1";
process.env.PI_TASK_WAKE_MIN = "1";
const { default: register } = await import("../taskwatcher.ts");
const { statusPath, withTaskLock, writeStatusAtomic } = await import("../task-files.ts");

test("a status request during a poll waits for a fresh scan", async t => {
	const handlers = {};
	const lines = [];
	const ctx = { ui: {
		theme: { fg: (_, text) => text },
		setStatus: (_, value) => lines.push(value),
		notify() {},
	} };
	let list;
	register({
		on: (name, fn) => { handlers[name] = fn; },
		registerTool() {},
		registerCommand: (_, command) => { list = command.handler; },
	});

	const started = Promise.withResolvers();
	const resume = Promise.withResolvers();
	const readdir = fs.readdir;
	const timer = setTimeout(() => started.reject(new Error("poll did not start")), 5000);
	t.after(() => {
		clearTimeout(timer);
		resume.resolve();
		handlers.session_shutdown();
		fs.readdir = readdir;
		syncBuiltinESMExports();
	});
	// Pause after the first scan takes its snapshot, before it can render.
	let scans = 0;
	fs.readdir = async (...args) => {
		scans++;
		const files = await readdir(...args);
		started.resolve();
		await resume.promise;
		return files;
	};
	syncBuiltinESMExports();
	handlers.session_start({}, ctx);
	await started.promise;
	await fs.writeFile(join(dir, "job.json"), JSON.stringify({ done: 3, total: 4 }));
	const request = list("", ctx);
	const second = list("", ctx);
	assert.equal(scans, 1, "no overlapping scans");
	resume.resolve();
	await Promise.all([request, second]);
	assert.match(lines.at(-1) ?? "", /job 3\/4/);
	assert.equal(scans, 4, "one poll, one shared refresh and two listings");
});

for (const action of ["auto-claim", "published claim", "set", "remove", "claim", "clear"]) {
	test(`a pending ${action} cannot affect a new session`, { timeout: 5000 }, async t => {
		const handlers = {};
		const reminders = [];
		const notices = [];
		const ctx = id => ({
			sessionManager: { getSessionId: () => id },
			ui: {
				theme: { fg: (_, text) => text }, setStatus() {},
				notify: () => notices.push(id),
			},
		});
		let list, tool;
		register({
			on: (name, fn) => { handlers[name] = fn; },
			registerTool: def => { tool = def; },
			registerCommand: (_, command) => { list = command.handler; },
			sendUserMessage: text => reminders.push(text),
		});

		const job = statusPath("job");
		const paused = Promise.withResolvers();
		const resume = Promise.withResolvers();
		const published = action === "published claim";
		const automatic = action === "auto-claim" || published;
		const rename = fs.rename;
		t.after(() => {
			resume.resolve();
			handlers.session_shutdown();
			fs.rename = rename;
			syncBuiltinESMExports();
			delete process.env.PI_TASK_SHOW_OWNERLESS;
		});
		// Stop just before taking the lock or just after publishing the claim.
		async function pause() {
			paused.resolve();
			await resume.promise;
		}
		fs.rename = async (from, to) => {
			if (!published && to === join(dir, ".task-job.lock")) await pause();
			await rename(from, to);
			if (published && to === job) await pause();
		};
		syncBuiltinESMExports();
		process.env.PI_TASK_SHOW_OWNERLESS = automatic ? "1" : "0";
		const updated = Math.floor(Date.now() / 1000) - 300;
		await fs.writeFile(job, JSON.stringify({ id: "job", done: 1, total: 2, updated }));
		const a = ctx("A");
		handlers.session_start({}, a);
		const useTool = action === "set" || action === "remove";
		const input = action === "claim" ? "claim job" : action;
		const pending = useTool
			? tool.execute(action, { action, id: "job", total: 7 })
			: list(automatic ? "" : input, a);
		await paused.promise;
		handlers.session_shutdown();
		notices.length = 0;
		process.env.PI_TASK_SHOW_OWNERLESS = "0";
		handlers.session_start({}, ctx("B"));
		resume.resolve();
		const result = await pending;
		const task = JSON.parse(await fs.readFile(job, "utf8"));
		assert.deepEqual(reminders, []);
		assert.equal(task.owner, published ? "A" : undefined);
		assert.equal(task.total, 2);
		assert.ok(!notices.includes("A"));
		if (useTool) assert.equal(result.isError, true);
	});
}

for (const persistent of [false, true]) {
	test(`a ${persistent ? "persistent" : "transient"} replacement conflict leaves no scratch file`, async t => {
		const file = statusPath("busy");
		const rename = fs.rename;
		let attempts = 0;
		t.after(() => {
			fs.rename = rename;
			syncBuiltinESMExports();
		});
		await fs.writeFile(file, JSON.stringify({ done: 1, total: 4 }));
		fs.rename = async (from, to) => {
			if (to === file) {
				attempts++;
				if (persistent || attempts === 1) throw Object.assign(new Error("busy"), { code: "EPERM" });
			}
			return rename(from, to);
		};
		syncBuiltinESMExports();
		const write = withTaskLock("busy", () => writeStatusAtomic({ id: "busy", done: 2, total: 4 }));
		const recovered = process.platform === "win32" && !persistent;
		if (recovered) await write;
		else await assert.rejects(write, /cannot write status file/);
		assert.equal(JSON.parse(await fs.readFile(file, "utf8")).done, recovered ? 2 : 1);
		if (process.platform !== "win32") assert.equal(attempts, 1);
		assert.deepEqual((await fs.readdir(dir)).filter(name => name.endsWith(".tmp")), []);
	});
}
