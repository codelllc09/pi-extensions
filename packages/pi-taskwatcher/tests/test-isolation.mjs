#!/usr/bin/env node
// Two sessions share a status directory. Each watches its own tasks by default.
// Updating an existing ownerless task leaves it unclaimed.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = mkdtempSync(join(tmpdir(), "task-status-iso-"));
process.on("exit", () => rmSync(DIR, { recursive: true, force: true }));
process.env.PI_TASK_STATUS_DIR = DIR;
process.env.PI_TASK_REFRESH_MS = "500";
process.env.PI_TASK_SHOW_OWNERLESS = "0";

const mod = await import("../taskwatcher.ts");

function makeSession(sid) {
	const s = { sid, nudges: [], lines: [], notes: [], handlers: {}, tool: undefined, cmd: undefined };
	const pi = {
		on: (ev, h) => (s.handlers[ev] = h),
		registerCommand: (name, def) => (s.cmd = { name, def }),
		registerTool: (d) => (s.tool = d),
		sendUserMessage: (text, opts) => s.nudges.push([text, opts]),
	};
	mod.default(pi);
	s.ctx = {
		ui: {
			notify: (m, k) => s.notes.push([m, k]),
			setStatus: (_k, v) => s.lines.push(v),
			theme: { fg: (_s, x) => x },
		},
		sessionManager: { getSessionId: () => sid },
	};
	return s;
}

const A = makeSession("sess-A");
const B = makeSession("sess-B");
await A.handlers.session_start({}, A.ctx);
await B.handlers.session_start({}, B.ctx);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (cond, name) => { cond ? (pass++, console.log(`  ✓ ${name}`)) : (fail++, console.error(`  ✗ ${name}`)); };

console.log("1. A-owned chips render in A only");
await A.tool.execute("t", { action: "set", id: "iso1", label: "OnlyA", total: 4 }, undefined, undefined, A.ctx);
ok(A.lines.some((l) => l?.includes("OnlyA")), "A's footer shows it");
await sleep(1300);
ok(!B.lines.some((l) => l?.includes("OnlyA")), "B's footer does not");
ok(JSON.parse(readFileSync(`${DIR}/iso1.json`, "utf-8")).owner === "sess-A", "file stamped owner=sess-A");

console.log("2. stale A-owned task wakes A only");
writeFileSync(`${DIR}/iso1.json`, JSON.stringify({ ...JSON.parse(readFileSync(`${DIR}/iso1.json`, "utf-8")), updated: Math.floor(Date.now() / 1000) - 600 }));
await sleep(1500);
ok(A.nudges.length === 1 && A.nudges[0][0].includes("OnlyA"), `A nudged once (got ${A.nudges.length})`);
ok(B.nudges.length === 0, `B never nudged (got ${B.nudges.length})`);

console.log("3. ownerless tasks: no chip, no nudge — but announced once, never silent");
writeFileSync(`${DIR}/noown.json`, JSON.stringify({ id: "noown", label: "NoOwner", done: 1, total: 8, updated: Math.floor(Date.now() / 1000) - 600 }));
A.lines.length = 0; B.lines.length = 0; A.notes.length = 0; B.notes.length = 0;
await sleep(1600);
ok(!A.lines.some((l) => l?.includes("NoOwner")), "no chip in A");
ok(!B.lines.some((l) => l?.includes("NoOwner")), "no chip in B");
ok(A.nudges.length === 1 && B.nudges.length === 0, "no new nudges anywhere");
const annA = A.notes.filter(([m]) => m.includes("un-attributed")).length;
ok(annA === 1 && A.notes.some(([m]) => m.includes("claim noown")), "A's user warned once with claim recipe");
ok(B.notes.some(([m]) => m.includes("un-attributed")), "B's user warned too (each session notifies its own)");
A.notes.length = 0;
await sleep(1100);
ok(!A.notes.some(([m]) => m.includes("un-attributed")), "announcement not repeated");

console.log("4. PI_TASK_SHOW_OWNERLESS=1 restores display + exactly-one claim+nudge");
process.env.PI_TASK_SHOW_OWNERLESS = "1";
const before = A.nudges.length + B.nudges.length;
await sleep(2200);
const totalNudges = A.nudges.length + B.nudges.length;
const claimed = JSON.parse(readFileSync(`${DIR}/noown.json`, "utf-8"));
ok(totalNudges === before + 1, `exactly one new nudge (A=${A.nudges.length}, B=${B.nudges.length})`);
ok(claimed.owner === "sess-A" || claimed.owner === "sess-B", `file claimed (owner=${claimed.owner})`);
process.env.PI_TASK_SHOW_OWNERLESS = "0";

console.log("5. /task-status lists everything with markers");
writeFileSync(`${DIR}/fresh.json`, JSON.stringify({ id: "fresh", label: "Fresh", done: 0, total: 2, updated: Math.floor(Date.now() / 1000) }));
B.notes.length = 0;
await B.cmd.def.handler("", B.ctx);
const listing = B.notes.map(([m]) => m).join("\n");
ok(listing.includes("OnlyA") && listing.includes("[other]"), "foreign task marked [other]");
ok(listing.includes("[ownerless]"), "unowned task marked [ownerless]");
ok(listing.includes("claim <id>"), "claim hint shown");

console.log("6. claim / no implicit adoption / release");
// tool-level claim (the agent path): adopt un-attributed, refuse foreign
writeFileSync(`${DIR}/toolc.json`, JSON.stringify({ id: "toolc", label: "ToolC", done: 1, total: 4, updated: Math.floor(Date.now() / 1000) }));
let r = await A.tool.execute("t", { action: "claim", id: "toolc" }, undefined, undefined, A.ctx);
ok(!r.isError && r.content[0].text.includes("claimed"), "tool claim adopts un-attributed task");
ok(JSON.parse(readFileSync(`${DIR}/toolc.json`, "utf-8")).owner === "sess-A", "owner stamped by tool claim");
r = await B.tool.execute("t", { action: "claim", id: "toolc" }, undefined, undefined, B.ctx);
ok(r.isError && r.content[0].text.includes("another conversation"), "tool claim refuses foreign-owned");
// The result suggests a claim. The bump itself leaves ownership unchanged.
writeFileSync(`${DIR}/hint.json`, JSON.stringify({ id: "hint", label: "Hint", done: 0, total: 2, updated: Math.floor(Date.now() / 1000) }));
r = await A.tool.execute("t", { action: "bump", id: "hint" }, undefined, undefined, A.ctx);
ok(!r.isError && r.content[0].text.includes("un-attributed") && r.content[0].text.includes('"claim"'), "bump result carries the adopt hint");
ok(!("owner" in JSON.parse(readFileSync(`${DIR}/hint.json`, "utf-8"))), "bump still does not steal");
await A.cmd.def.handler("claim noown", A.ctx); // noown now owned by whoever claimed in step 4
const claimedBy = JSON.parse(readFileSync(`${DIR}/noown.json`, "utf-8")).owner;
B.notes.length = 0;
await B.cmd.def.handler("claim noown", B.ctx);
if (claimedBy === "sess-A") {
	ok(B.notes.some(([m]) => m.includes("belongs to another conversation")), "claim refuses foreign-owned task");
} else {
	ok(B.notes.some(([m, kind]) => kind === "info" && m.includes('claimed "noown"')), "the owner can claim again");
}
// Another session may have created this task without recording an owner.
writeFileSync(`${DIR}/adopt.json`, JSON.stringify({ id: "adopt", label: "Adopt", done: 0, total: 3, updated: Math.floor(Date.now() / 1000) }));
await B.tool.execute("t", { action: "bump", id: "adopt", n: 1 }, undefined, undefined, B.ctx);
ok(!("owner" in JSON.parse(readFileSync(`${DIR}/adopt.json`, "utf-8"))), "tool bump does NOT adopt an existing un-stamped task");
ok(!B.lines.some((l) => l?.includes("Adopt")), "and its chip stays out of B's footer");
// explicit claim adopts; release gives it back
await B.cmd.def.handler("claim adopt", B.ctx);
ok(JSON.parse(readFileSync(`${DIR}/adopt.json`, "utf-8")).owner === "sess-B", "explicit claim adopts");
await B.cmd.def.handler("release adopt", B.ctx);
ok(!("owner" in JSON.parse(readFileSync(`${DIR}/adopt.json`, "utf-8"))), "release strips owner");

// The command and the tool work on the same task, including fields written by scripts.
const legacyPath = join(DIR, "legacy.json");
const legacy = () => JSON.parse(readFileSync(legacyPath, "utf-8"));
writeFileSync(legacyPath, JSON.stringify({ done: 1, total: 5, unit: "pages", extra: 42 }));
await A.cmd.def.handler("claim legacy", A.ctx);
ok(legacy().owner === "sess-A" && legacy().id === "legacy", "claim uses the filename when id is missing");
r = await A.tool.execute("t", { action: "release", id: "legacy" });
ok(!r.isError && !legacy().owner, "the tool can release a command claim");
r = await B.tool.execute("t", { action: "claim", id: "legacy" });
ok(!r.isError && legacy().owner === "sess-B", "another session can claim after release");
await B.tool.execute("t", { action: "bump", id: "legacy", n: 2 });
ok(legacy().done === 3 && legacy().owner === "sess-B", "bump preserves the new owner");
ok(legacy().unit === "pages" && legacy().extra === 42, "updates preserve external fields");
await B.cmd.def.handler("release legacy", B.ctx);
ok(!legacy().owner, "the command can release a tool claim");

// Make the temporary write fail without changing the source file.
const blocked = legacyPath + "." + process.pid + ".tmp";
mkdirSync(blocked);
A.notes.length = 0;
await A.cmd.def.handler("claim legacy", A.ctx);
ok(A.notes.some(([message, kind]) => kind === "error" && message.includes("cannot write status file")),
	"the command reports a failed ownership write");
r = await A.tool.execute("t", { action: "claim", id: "legacy" });
ok(r.isError && r.content[0].text.includes("cannot write status file"), "the tool reports the same failure");
ok(!legacy().owner, "a failed claim leaves the original file intact");
rmSync(blocked, { recursive: true });

console.log("7. ghosts: finished/aged-out ownerless files never announce (no haunting)");
// Completed tasks stay in the listing without a claim warning.
writeFileSync(`${DIR}/ghost-done.json`, JSON.stringify({ id: "ghost-done", label: "GhostDone", done: 3, total: 3, note: "3/3 完成", updated: Math.floor(Date.now() / 1000) - 3 * 86400 }));
// This unfinished task was last updated a day ago, outside the display window.
writeFileSync(`${DIR}/ghost-aged.json`, JSON.stringify({ id: "ghost-aged", label: "GhostAged", done: 1, total: 3, updated: Math.floor(Date.now() / 1000) - 86400 }));
// A recent unfinished task should still trigger a warning.
writeFileSync(`${DIR}/live2.json`, JSON.stringify({ id: "live2", label: "Live2", done: 1, total: 4, updated: Math.floor(Date.now() / 1000) - 60 }));
A.notes.length = 0; B.notes.length = 0; A.lines.length = 0;
await sleep(1600);
const ghostA = A.notes.filter(([m]) => m.includes("un-attributed"));
ok(!ghostA.some(([m]) => m.includes("GhostDone")), "done ownerless file NOT announced (the ghost case)");
ok(!ghostA.some(([m]) => m.includes("GhostAged")), "aged-out ownerless file NOT announced");
ok(ghostA.some(([m]) => m.includes("claim live2")), "live ownerless task still announced with claim recipe");
ok(!B.notes.some(([m]) => m.includes("GhostDone")), "B not haunted either");
ok(!A.lines.some((l) => l?.includes("Ghost")), "ghosts render no chip");
// The listing includes finished ownerless tasks.
A.notes.length = 0;
await A.cmd.def.handler("", A.ctx);
const listing7 = A.notes.map(([m]) => m).join("\n");
ok(listing7.includes("GhostDone") && listing7.includes("[ownerless]"), "ghost still listed [ownerless] in /task-status");
// This task was too old to announce. A fresh timestamp makes it eligible.
writeFileSync(`${DIR}/ghost-aged.json`, JSON.stringify({ id: "ghost-aged", label: "GhostAged", done: 1, total: 3, updated: Math.floor(Date.now() / 1000) }));
A.notes.length = 0;
await sleep(1600);
ok(A.notes.some(([m]) => m.includes("claim ghost-aged")), "revived ownerless task announces (guard is liveness, not a one-shot)");

await A.handlers.session_shutdown?.();
await B.handlers.session_shutdown?.();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
