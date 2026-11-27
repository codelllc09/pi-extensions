// test-wake-batch.mjs — follow-up wakes: short merge window
//
// Real child processes; the 10 s demote floor keeps every case ≥ 10 s.
// Runtime ≈ 75 s:
//   A  pair finishing 0.7 s apart → ONE message, both notices in order
//   B  lone notice is held (not sent at once); session_shutdown sends it
//   C  flush failure is announced once and the buffer recovers
//   D  size guard splits an oversized batch, nothing lost
//   E  invalid PI_AUTOBG_WAKE_BATCH_MS is reported, the default stays
import { mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { ok as rawOk } from "node:assert/strict";
let passed = 0;
const ok = (...a) => { rawOk(...a); passed++; };

const DIR = `/tmp/autobg-batch-test-${Date.now()}`;
mkdirSync(DIR, { recursive: true });
process.env.PI_TASK_STATUS_DIR = DIR;
process.env.PI_AUTOBG_DIR = `${DIR}/bg`;
process.env.PI_AUTOBG_DEMOTE_MS = "10000";
process.env.PI_AUTOBG_WAKE_BATCH_MS = "1500";
process.env.PI_AUTOBG_CLEANUP = "0";

const mod = await import("../autobg.ts");
const sent = [];
const notes = [];
let bashTool;
const handlers = {};
const pi = {
	on: (ev, h) => (handlers[ev] = h),
	registerCommand: () => {},
	registerTool: (d) => (bashTool = d),
	sendUserMessage: (text, opts) => sent.push([text, opts]),
};
mod.default(pi);
const uiCtx = {
	ui: { notify: (m, k) => notes.push([m, k]) },
	sessionManager: { getSessionId: () => "sess-batch" },
	abort: () => {},
};
await handlers.session_start({}, uiCtx);
ok(!notes.some(([m]) => m.includes("PI_AUTOBG_WAKE_BATCH_MS")), "a valid window value is not reported");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (args) => bashTool.execute("tc", args, undefined, undefined);
const delivered = () => sent.filter(([, o]) => o?.deliverAs === "followUp");

// ── A. pair: completions 0.7 s apart → one message ───────────────────────
{
	await Promise.all([run({ command: "sleep 11.2; echo A-done" }), run({ command: "sleep 11.9; echo B-done" })]);
	await sleep(2300); // t≈12.3 s: the first finished (+grace) at 11.7 s, window still open
	ok(delivered().length === 0, "A: the first completion is held, not sent at once");
	await sleep(2200); // t≈14.5 s: flush at 11.7 s + 1.5 s
	const f = delivered();
	ok(f.length === 1, `A: the pair is sent as ONE message (got ${f.length})`);
	ok(f[0]?.[0].startsWith("[autobg] 2 notices arrived close together"), "A: batch header names the count");
	ok(f[0][0].indexOf("A-done") < f[0][0].indexOf("B-done"), "A: notices keep completion order");
	ok((f[0][0].match(/\(sent \d{4}-/g) ?? []).length === 2, "A: each notice keeps its own stamp");
}

// ── B. lone notice: held, then sent at once by session_shutdown ──────────
{
	sent.length = 0;
	await run({ command: "sleep 11; echo C-done" });
	await sleep(2100); // t≈12.1 s: finished (+grace) at 11.5 s, window open until 13 s
	ok(delivered().length === 0, "B: a lone notice waits for the window");
	await handlers.session_shutdown?.();
	const f = delivered();
	ok(f.length === 1 && f[0]?.[0].includes("C-done"), "B: shutdown flushes the held notice");
	ok(!f[0][0].startsWith("[autobg] "), "B: a lone notice goes out unchanged (no batch header)");
	await handlers.session_start({}, uiCtx); // re-entry: wakes live again
}

// ── C. flush failure is announced once; the buffer recovers ──────────────
{
	const good = pi.sendUserMessage;
	pi.sendUserMessage = () => { throw new Error("boom"); };
	sent.length = 0;
	notes.length = 0;
	await run({ command: "sleep 11; echo D-done" }); // flushed (and fails) at ~13 s
	await run({ command: "sleep 11; echo E-done" }); // a second flush, fails at ~23.5 s
	await sleep(3600);
	const fails = () => notes.filter(([m, k]) => k === "error" && m.includes("wake for batch failed")).length;
	ok(fails() === 1, "C: a failed flush is announced");
	await sleep(10_500);
	ok(fails() === 1, "C: announced once per session, not once per flush");
	pi.sendUserMessage = good;
	sent.length = 0;
	await run({ command: "sleep 11; echo F-done" });
	await sleep(3700);
	const f = delivered();
	ok(f.length === 1 && f[0]?.[0].includes("F-done") && !f[0][0].includes("D-done"), "C: the buffer is not stuck after a failed flush");
}

// ── D. size guard: an oversized batch is split, nothing lost ─────────────
{
	sent.length = 0;
	await Promise.all(
		[1, 2, 3, 4, 5, 6].map((i) => run({ command: `sleep 11.${i}; head -c 2100 /dev/zero | tr '\\0' x; echo D${i}` })),
	);
	await sleep(4500); // exits 11.1–11.6 s; first flush ≈ 13.1 s, the overflow ≈ 13.6 s
	const f = delivered();
	ok(f.length === 2, `D: six ~2.3 kB notices are split (got ${f.length} messages)`);
	ok(f[0]?.[0].startsWith("[autobg] 5 notices arrived close together"), "D: the first message stops at the size guard");
	ok([1, 2, 3, 4, 5].every((i) => f[0][0].includes(`D${i}`)), "D: first message carries notices 1–5");
	ok(f[1]?.[0].includes("D6") && !f[1][0].startsWith("[autobg] "), "D: the overflow goes out alone, unchanged");
	ok(f.every(([m]) => m.length <= 12_000), "D: no message exceeds the size guard");
}

await handlers.session_shutdown?.(); // settle: nothing may pin the loop

// ── E. invalid window value is reported, the default stays ───────────────
{
	const out = execFileSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`
			process.env.PI_TASK_STATUS_DIR = ${JSON.stringify(DIR)};
			process.env.PI_AUTOBG_DIR = ${JSON.stringify(`${DIR}/bg`)};
			process.env.PI_AUTOBG_CLEANUP = "0";
			process.env.PI_AUTOBG_WAKE_BATCH_MS = "abc";
			const mod = await import(${JSON.stringify(new URL("../autobg.ts", import.meta.url).href)});
			const notes = []; const handlers = {};
			mod.default({ on: (ev, h) => (handlers[ev] = h), registerCommand: () => {}, registerTool: () => {}, sendUserMessage: () => {} });
			await handlers.session_start({}, { ui: { notify: (m, k) => notes.push(m + "|" + k) }, sessionManager: { getSessionId: () => "x" }, abort: () => {} });
			console.log(notes.filter((n) => n.includes("WAKE_BATCH_MS")).join("\\n"));
			`,
		],
		{ encoding: "utf8" },
	);
	ok(out.includes('PI_AUTOBG_WAKE_BATCH_MS="abc" invalid/below 100 → 2000'), "E: a bad window value is reported with the default");
}

console.log(`${passed} passed, 0 failed`);
rmSync(DIR, { recursive: true, force: true });
