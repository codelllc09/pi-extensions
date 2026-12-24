// Check platform-specific replacement of busy task files.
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
