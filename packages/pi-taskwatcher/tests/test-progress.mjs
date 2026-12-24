// Check progress refreshes and replacement of busy task files.
import { strict as assert } from "node:assert";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

process.env.PI_TASK_ISOLATION = "1";
process.env.PI_TASK_WAKE = "1";
process.env.PI_TASK_WAKE_MIN = "1";
const dir = await fs.mkdtemp(join(tmpdir(), "task-refresh-"));
after(() => fs.rm(dir, { recursive: true, force: true }));
process.env.PI_TASK_STATUS_DIR = dir;
const { statusPath, withTaskLock, writeStatusAtomic } = await import("../task-files.ts");

test("a status request during a poll waits for a fresh scan", async t => {
	const { default: register } = await import("../taskwatcher.ts");
	const handlers = {};
	const lines = [];
	const notices = [];
	const ctx = { ui: {
		theme: { fg: (_, text) => text },
		setStatus: (_, value) => lines.push(value),
		notify: message => notices.push(message),
	} };
	let list;
	register({
		on: (name, fn) => { handlers[name] = fn; },
		registerTool() {},
		registerCommand: (_, command) => { list = command.handler; },
	});

	t.after(() => fs.rm(statusPath("job"), { force: true }));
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
	assert.equal(notices.filter(s => s.includes("3/4")).length, 2);
	assert.equal(scans, 4, "one poll, one shared refresh and two listings");
});

for (const persistent of [false, true]) {
	test(`a ${persistent ? "persistent" : "transient"} replacement conflict preserves the last published status`, async t => {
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
		assert.equal(attempts, process.platform !== "win32" ? 1 : persistent ? 5 : 2);
		if (process.platform === "win32") {
			assert.deepEqual((await fs.readdir(dir)).filter(name => name.endsWith(".tmp")), []);
		}
	});
}

for (const action of ["auto-claim", "published claim", "set", "bump", "done", "remove", "claim", "release", "clear", "staged write"]) {
	test(`a pending ${action} cannot affect a new session`, { timeout: 5000 }, async t => {
		const { default: register } = await import("../taskwatcher.ts");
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
		const staged = action === "staged write";
		const write = fs.writeFile;
		const rename = fs.rename;
		t.after(() => {
			resume.resolve();
			handlers.session_shutdown();
			fs.rename = rename;
			fs.writeFile = write;
			syncBuiltinESMExports();
			delete process.env.PI_TASK_SHOW_OWNERLESS;
		});
		// Pause before acquiring the lock, while staging a write or just after publishing.
		async function pause() {
			paused.resolve();
			await resume.promise;
		}
		fs.writeFile = async (path, ...args) => {
			await write(path, ...args);
			if (staged && String(path).startsWith(job + ".")) await pause();
		};
		let blocked = false;
		fs.rename = async (from, to) => {
			if (!published && !staged && to === join(dir, ".task-job.lock") && !blocked) {
				blocked = true;
				await pause();
			}
			await rename(from, to);
			if (published && to === job) await pause();
		};
		syncBuiltinESMExports();
		process.env.PI_TASK_SHOW_OWNERLESS = automatic ? "1" : "0";
		const updated = Math.floor(Date.now() / 1000) - 300;
		await fs.writeFile(job, JSON.stringify({ id: "job", done: 1, total: 2, updated }));
		const a = ctx("A");
		handlers.session_start({}, a);
		const useTool = ["set", "bump", "done", "remove"].includes(action) || staged;
		const input = action === "claim" || action === "release" ? action + " job" : action;
		const pending = useTool
			? tool.execute(action, { action: staged ? "set" : action, id: "job", total: 7 })
			: list(automatic ? "" : input, a);
		await paused.promise;
		handlers.session_shutdown();
		notices.length = 0;
		process.env.PI_TASK_SHOW_OWNERLESS = "0";
		const b = ctx("B");
		handlers.session_start({}, b);
		const before = { id: "job", done: 1, total: 2, updated };
		if (published) before.owner = "A";
		// Simulate a new writer winning the lock before A enters.
		if (!automatic && !staged) {
			if (action !== "claim") before.owner = "B";
			before.done = 3;
			before.total = 9;
			before.updated = Math.floor(Date.now() / 1000);
			await withTaskLock("job", async () => writeStatusAtomic(before));
		}
		resume.resolve();
		const result = await pending;
		const task = JSON.parse(await fs.readFile(job, "utf8"));
		assert.deepEqual(reminders, []);
		assert.deepEqual(task, before);
		assert.ok(!(await fs.readdir(dir)).some(name => name.startsWith("job.json.")));
		assert.ok(!notices.includes("A"));
		if (useTool) assert.equal(result.isError, true);
	});
}

test("restarting with a changed session ID resets the watcher even if the context is reused", async t => {
	const { default: register } = await import("../taskwatcher.ts");
	const handlers = {};
	let tool;
	register({
		on: (name, fn) => { handlers[name] = fn; },
		registerTool: def => { tool = def; },
		registerCommand() {},
	});
	t.after(() => handlers.session_shutdown());
	let id;
	const ctx = {
		sessionManager: { getSessionId() {
			if (!id) throw new Error("no session");
			return id;
		} },
		ui: { theme: { fg: (_, text) => text }, setStatus() {}, notify() {} },
	};
	const set = () => tool.execute("set", { action: "set", id: "restart", total: 5 });
	const owner = async () => JSON.parse(await fs.readFile(statusPath("restart"), "utf8")).owner;
	handlers.session_start({}, ctx);
	assert.ok(!(await set()).isError);
	assert.equal(await owner(), undefined);
	id = "first";
	handlers.session_start({}, ctx);
	const old = set();
	id = "second";
	handlers.session_start({}, ctx);
	assert.equal((await old).isError, true);
	assert.equal(await owner(), undefined);
	assert.ok(!(await set()).isError);
	assert.equal(await owner(), "second");
});
