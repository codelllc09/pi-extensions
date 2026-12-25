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
const { default: register } = await import("../taskwatcher.ts");

// Pi emits a new context for each bindExtensions call on the same runner.
function binding(t) {
	const handlers = {};
	const lines = [], reminders = [], notes = [], levels = [];
	let id = "one", valid = true, tool, list;
	const manager = { getSessionId: () => id };
	const ctx = () => ({
		get sessionManager() {
			if (!valid) throw new Error("extension context is stale");
			return manager;
		},
		ui: {
			theme: { fg: (_, text) => text },
			setStatus: (_, value) => lines.push(value),
			notify(text, level) { notes.push(text); levels.push(level); },
		},
	});
	register({
		on: (name, fn) => { handlers[name] = fn; },
		registerTool: def => { tool = def; },
		registerCommand: (_, command) => { list = command.handler; },
		sendUserMessage: text => reminders.push(text),
	});
	t.after(async () => {
		handlers.session_shutdown();
		for (const name of ["old", "later"]) await fs.rm(statusPath(name), { force: true });
	});
	return {
		lines, reminders, notes, levels,
		bind(next = id) { id = next; handlers.session_start({}, ctx()); },
		switchTo(next) { id = next; },
		invalidate() { valid = false; },
		scan: (args = "") => list(args, ctx()),
		call: (action, id) => tool.execute(action, { action, id, total: 4 }, undefined, undefined, ctx()),
	};
}

test("rebinding the same session preserves pending work and reminder history", async t => {
	const session = binding(t);
	const updated = Math.floor(Date.now() / 1000) - 180;
	await fs.writeFile(statusPath("old"), JSON.stringify({ id: "old", done: 1, total: 3, owner: "one", updated }));
	session.bind();
	await session.scan();
	assert.equal(session.reminders.length, 1);
	const pending = session.call("bump", "later");
	session.bind();
	const result = await pending;
	await session.scan();
	assert.ok(!result.isError, result.content[0].text);
	assert.equal(session.reminders.length, 1);
	assert.match(session.lines.at(-1), /later 1\/4/);
});

test("the first scan after a rebind paints a fresh UI, even for an empty session", async t => {
	const session = binding(t);
	session.bind();
	await session.call("set", "old");
	assert.match(session.lines.at(-1), /old 0\/4/);
	session.lines.length = 0;
	session.bind();
	await session.scan();
	assert.match(session.lines.at(-1), /old 0\/4/);
	session.bind("two");
	await session.scan();
	assert.equal(session.lines.at(-1), undefined);
});

for (const action of ["remove", "clear", "set", "bump"]) {
	test(`changing a bound session ID cancels a pending ${action} before rebinding`, async t => {
		const session = binding(t);
		session.bind();
		await session.call("set", "old");
		const replacement = { id: "old", owner: "two", done: 2, total: 7 };
		let pending;
		await withTaskLock("old", async () => {
			pending = action === "clear" ? session.scan("clear") : session.call(action, "old");
			// An SDK client changes the active ID without sending session_start.
			session.switchTo("two");
			await writeStatusAtomic(replacement);
		});
		const result = await pending;
		assert.deepEqual(JSON.parse(await fs.readFile(statusPath("old"), "utf8")), replacement);
		if (action !== "clear") assert.equal(result.isError, true);
	});
}

test("a tool started after a bound ID switch does not inherit the previous owner", async t => {
	const session = binding(t);
	session.bind();
	session.switchTo("two");
	assert.ok(!(await session.call("set", "old")).isError);
	assert.equal(JSON.parse(await fs.readFile(statusPath("old"), "utf8")).owner, undefined);
	const current = session.call("set", "later");
	session.bind();
	assert.ok(!(await current).isError);
	assert.equal(JSON.parse(await fs.readFile(statusPath("later"), "utf8")).owner, "two");
});

test("disposing an SDK runner while waiting for a lock cannot delete a task", async t => {
	const session = binding(t);
	session.bind();
	await session.call("set", "old");
	const pending = session.call("remove", "old");
	session.invalidate();
	assert.equal((await pending).isError, true);
	assert.equal(JSON.parse(await fs.readFile(statusPath("old"), "utf8")).owner, "one");
});

for (const action of ["set", "bump", "done", "remove", "clear"]) {
	test(`disposing before the first bind cancels a pending ${action}`, async t => {
		const session = binding(t);
		const original = JSON.stringify({ id: "old", done: 1, total: 3 });
		await fs.writeFile(statusPath("old"), original);
		const pending = action === "clear" ? session.scan("clear") : session.call(action, "old");
		session.invalidate();
		const result = await pending;
		if (action !== "clear") assert.equal(result.isError, true);
		assert.equal(await fs.readFile(statusPath("old"), "utf8"), original);
		assert.deepEqual(session.lines, []);
		assert.deepEqual(session.reminders, []);
	});
}

test("unbound tools do not start the UI or assign owners before the session binds", async t => {
	const session = binding(t);
	assert.ok(!(await session.call("set", "old")).isError);
	assert.equal(JSON.parse(await fs.readFile(statusPath("old"), "utf8")).owner, undefined);
	assert.deepEqual(session.lines, []);
	const pending = session.call("set", "later");
	session.bind();
	assert.ok(!(await pending).isError);
	assert.equal(JSON.parse(await fs.readFile(statusPath("later"), "utf8")).owner, "one");
});

test("binding a different session cancels a pending unbound tool", async t => {
	const session = binding(t);
	const pending = session.call("set", "old");
	session.bind("two");
	assert.equal((await pending).isError, true);
	await assert.rejects(fs.stat(statusPath("old")), { code: "ENOENT" });
});

test("the first bind preserves a tool started after an unbound session switch", async t => {
	const session = binding(t);
	assert.ok(!(await session.call("set", "old")).isError);
	session.switchTo("two");
	const current = session.call("set", "later");
	session.bind();
	assert.ok(!(await current).isError);
	assert.equal(JSON.parse(await fs.readFile(statusPath("later"), "utf8")).owner, "two");
});

test("an unbound session switch cancels earlier work even before the next bind", async t => {
	const session = binding(t);
	const pending = session.call("set", "old");
	session.switchTo("two");
	assert.equal((await pending).isError, true);
	await assert.rejects(fs.stat(statusPath("old")), { code: "ENOENT" });
	assert.ok(!(await session.call("set", "later")).isError);
	assert.equal(JSON.parse(await fs.readFile(statusPath("later"), "utf8")).owner, undefined);
});

for (const switched of [false, true]) {
	test(`an unbound listing is read-only ${switched ? "after an ID switch" : "before the first bind"}`, async t => {
		const session = binding(t);
		if (switched) {
			session.bind();
			session.switchTo("two");
		}
		const updated = Math.floor(Date.now() / 1000) - 600;
		const foreign = { id: "old", owner: "third", note: "private", done: 1, total: 4, updated };
		const unowned = { id: "later", done: 2, total: 5, updated };
		await fs.writeFile(statusPath("old"), JSON.stringify(foreign));
		await fs.writeFile(statusPath("later"), JSON.stringify(unowned));
		const previous = process.env.PI_TASK_SHOW_OWNERLESS;
		t.after(() => {
			if (previous === undefined) delete process.env.PI_TASK_SHOW_OWNERLESS;
			else process.env.PI_TASK_SHOW_OWNERLESS = previous;
		});
		process.env.PI_TASK_SHOW_OWNERLESS = "1";
		await session.scan();
		assert.deepEqual(session.reminders, []);
		assert.deepEqual(session.lines, []);
		assert.match(session.notes.at(-1), /old .*\[other\].*private/);
		assert.match(session.notes.at(-1), /later .*\[ownerless\]/);
		assert.doesNotMatch(session.notes.at(-1), /claim <id>/);
		assert.deepEqual(JSON.parse(await fs.readFile(statusPath("later"), "utf8")), unowned);
		assert.deepEqual(JSON.parse(await fs.readFile(statusPath("old"), "utf8")), foreign);

		process.env.PI_TASK_SHOW_OWNERLESS = "0";
		session.bind();
		await session.scan();
		assert.ok(session.lines.length > 0);
		assert.doesNotMatch(session.lines.join(" "), /private/);
		assert.deepEqual(session.reminders, []);
	});
}

function failStatusRead(t, code) {
	const readdir = fs.readdir;
	t.after(() => { fs.readdir = readdir; syncBuiltinESMExports(); });
	fs.readdir = async (path, ...args) => {
		if (path !== dir) return readdir(path, ...args);
		throw Object.assign(new Error("cannot read directory"), { code });
	};
	syncBuiltinESMExports();
}

for (const state of ["unbound", "switched", "bound"]) {
	test(`clear reports an unreadable directory without reporting success (${state})`, async t => {
		const session = binding(t);
		await fs.writeFile(statusPath("old"), '{"id":"old"}');
		failStatusRead(t, "EACCES");
		if (state !== "unbound") session.bind();
		if (state === "switched") session.switchTo("two");
		await session.scan("clear");
		assert.deepEqual(session.levels, ["error"]);
		assert.match(session.notes[0], /EACCES/);
		assert.deepEqual(session.reminders, []);
		assert.equal(await fs.readFile(statusPath("old"), "utf8"), '{"id":"old"}');
	});
}

test("clear treats a missing directory as empty", async t => {
	const session = binding(t);
	failStatusRead(t, "ENOENT");
	await session.scan("clear");
	assert.deepEqual(session.notes, ["Removed 0 task status file(s)"]);
	assert.deepEqual(session.levels, ["info"]);
});

test("clear drops a pending directory error after a session change", async t => {
	const session = binding(t);
	failStatusRead(t, "EACCES");
	const pending = session.scan("clear");
	session.switchTo("two");
	await pending;
	assert.deepEqual(session.notes, []);
});

test("an unbound command and tool belong to their respective sessions", async t => {
	const session = binding(t);
	await session.call("set", "old");
	const clearing = session.scan("clear");
	session.switchTo("two");
	const pending = session.call("set", "later");
	session.bind();
	await clearing;
	assert.ok(!(await pending).isError);
	assert.equal(JSON.parse(await fs.readFile(statusPath("old"), "utf8")).owner, undefined);
	assert.equal(JSON.parse(await fs.readFile(statusPath("later"), "utf8")).owner, "two");
});

test("a disposed SDK runner cannot claim an ownerless task during a scan", async t => {
	const session = binding(t);
	process.env.PI_TASK_SHOW_OWNERLESS = "1";
	t.after(() => { delete process.env.PI_TASK_SHOW_OWNERLESS; });
	const updated = Math.floor(Date.now() / 1000) - 180;
	await fs.writeFile(statusPath("old"), JSON.stringify({ id: "old", done: 1, total: 3, updated }));
	session.bind();
	const pending = session.scan();
	session.invalidate();
	await pending;
	assert.equal(JSON.parse(await fs.readFile(statusPath("old"), "utf8")).owner, undefined);
	assert.equal(session.reminders.length, 0);
});

test("a status request during a poll waits for a fresh scan", async t => {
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
