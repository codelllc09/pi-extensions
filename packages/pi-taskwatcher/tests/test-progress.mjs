// Check progress refreshes and replacement of busy task files.
import { strict as assert } from "node:assert";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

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
