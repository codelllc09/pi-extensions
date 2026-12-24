// Silence follows pipe activity, even when the log is missing or capped.
import { mkdirSync, mkdtempSync, rmSync, existsSync } from "node:fs";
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
process.env.PI_AUTOBG_MAX_LOG_KB = "1";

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

// After the log fills, a single stderr write must reset the 60-second timer.
const active = await bashTool.execute("active", {
	command: "sleep 0.5; printf '%02048d' 0; sleep 40; echo ACTIVE >&2; sleep 40",
	timeout: 0.1,
});
const activeId = /task id: (\S+)/.exec(active.content[0].text)?.[1];
ok(activeId, "active command detached");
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
ok(sent.some(m => m.includes(activeId) && m.includes("log truncated")), "active log reached its cap");
ok(sent.some(m => m.includes(activeId) && /output tail:.*ACTIVE/s.test(m)), "stderr survived truncation");
ok(!sent.some(m => m.includes(`Background task ${activeId} `) && m.includes("no log output for")),
	"activity after the cap prevents a false warning");
const stuck = sent.find((m) => m.includes("no log output for"));
ok(stuck, "stuck watch fires despite a missing log");
ok(stuck.includes("sleep 90"), "wake carries the command");

ok(sent.some(m => m.includes(id) && m.includes("Background command finished")), "quiet command exited");
console.log("10 passed, 0 failed");
