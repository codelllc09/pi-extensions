// A missing log counts as silence. The task should still trigger a warning.
import { mkdirSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { ok } from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = mkdtempSync(join(tmpdir(), "autobg-enolog-"));
process.on("exit", () => rmSync(DIR, { recursive: true, force: true }));
mkdirSync(join(DIR, "bg"), { recursive: true });
process.env.PI_TASK_STATUS_DIR = DIR;
process.env.PI_AUTOBG_DIR = join(DIR, "bg");
process.env.PI_AUTOBG_DEMOTE_MS = "10000";
process.env.PI_AUTOBG_BG_STUCK_S = "60";
process.env.PI_AUTOBG_TOUCH_S = "10";
process.env.PI_AUTOBG_TICK_MS = "1000";

const mod = await import("../autobg.ts");
const sent = [];
let bashTool;
const pi = {
	on: () => {},
	registerCommand: () => {},
	registerTool: (d) => (bashTool = d),
	sendUserMessage: (t) => sent.push(t),
};
mod.default(pi);
const uiCtx = { ui: { notify: () => {} }, sessionManager: { getSessionId: () => "enolog" }, abort: () => {} };

const r = await bashTool.execute("t", { command: "sleep 90" }, undefined, undefined);
ok(r.content[0].text.includes("[autobg]"), "demoted at 10 s");

// Wait for the log to open before removing it to simulate a missing file.
const id = /task id: (\S+)/.exec(r.content[0].text)?.[1];
ok(id, "demote notice names the task");
const log = join(DIR, "bg", `${id}.log`);
for (let i = 0; i < 100 && !existsSync(log); i++) {
	await new Promise((resolve) => setTimeout(resolve, 20));
}
ok(existsSync(log), "background log created before removal");
rmSync(log);

await new Promise((res) => setTimeout(res, 95_000));  // 60s threshold + 10s ticks: leave real headroom
const stuck = sent.find((m) => m.includes("no log output for"));
ok(stuck, "stuck watch fires despite a missing log");
ok(stuck.includes("sleep 90"), "wake carries the command");

const pid = Number(r.content[0].text.match(/pid (\d+)/)?.[1]);
try {
	if (pid && process.platform === "win32") {
		spawnSync(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
			["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
	} else if (pid) {
		process.kill(-pid, "SIGKILL");
	}
} catch {
	/* already gone */
}
console.log("5 passed, 0 failed");
process.exit(0);
