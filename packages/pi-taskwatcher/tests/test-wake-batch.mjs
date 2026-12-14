// test-wake-batch.mjs — follow-up wakes: short merge window
//
// Real child processes; the 10 s demote floor keeps every case ≥ 10 s.
// Runtime ≈ 140 s:
//   A  pair finishing 0.7 s apart → ONE message, both notices in order
//   B  lone notice is held (not sent at once); session_shutdown sends it
//   B2 a turn ending with user messages queued sends it too (turn_end)
//   C  flush failure is announced once and the buffer recovers
//   D  size guard splits an oversized batch, nothing lost
//   E  invalid PI_AUTOBG_WAKE_BATCH_MS is reported, the default stays
//   F  a steer wake never waits for the window
import { mkdirSync, readFileSync, rmSync } from "node:fs";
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
process.env.PI_AUTOBG_TICK_MS = "1000"; // F: the stall note must fire while a bg notice is still held
process.env.PI_AUTOBG_STALL_S = "30";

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
// The task behind a demote result has exited and been collected (finishBackground
// writes done=1 right before the wake): proves a "held" notice is not just a
// task that has not finished yet.
const isDone = (r) => {
	const id = /task id: (\S+)/.exec(r?.content?.[0]?.text ?? "")?.[1];
	try {
		return id !== undefined && JSON.parse(readFileSync(`${DIR}/${id}.json`, "utf8")).done === 1;
	} catch {
		return false;
	}
};

// The notices fit individually and their sum fits, but the batch header would overflow.
{
	const { wake, flushWakes } = mod;
	wake(pi, "first", "a".repeat(5940));
	wake(pi, "second", "b".repeat(5940));
	flushWakes(pi);
	const messages = delivered().map(([text]) => text);
	ok(messages.length === 2 && messages[0].startsWith("a") && messages[1].startsWith("b"),
		"batch length includes the header and separator");
	sent.length = 0;
}

// ── A. pair: completions 0.7 s apart → one message ───────────────────────
{
	const [rA] = await Promise.all([run({ command: "sleep 11.2; echo A-done" }), run({ command: "sleep 11.9; echo B-done" })]);
	await sleep(2300); // t≈12.3 s: the first finished (+grace) at 11.7 s, window still open
	ok(delivered().length === 0, "A: the first completion is held, not sent at once");
	ok(isDone(rA), "A: …although that task had already finished (its status file says done)");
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
	const rC = await run({ command: "sleep 11; echo C-done" });
	await sleep(2100); // t≈12.1 s: finished (+grace) at 11.5 s, window open until 13 s
	ok(delivered().length === 0, "B: a lone notice waits for the window");
	ok(isDone(rC), "B: …although the task had already finished");
	await handlers.session_shutdown?.();
	const f = delivered();
	ok(f.length === 1 && f[0]?.[0].includes("C-done"), "B: shutdown flushes the held notice");
	ok(!f[0][0].startsWith("[autobg] "), "B: a lone notice goes out unchanged (no batch header)");
	await handlers.session_start({}, uiCtx); // re-entry: wakes live again
}

// ── B2. a turn ending with user messages queued hands the held notice over ──
{
	sent.length = 0;
	const rG = await run({ command: "sleep 11; echo G-done" });
	await sleep(2100); // finished (+grace) at 11.5 s, window still open
	ok(delivered().length === 0, "B2: the notice is still held");
	ok(isDone(rG), "B2: …although the task had already finished");
	await handlers.turn_end?.({}, { hasPendingMessages: () => false });
	ok(delivered().length === 0, "B2: a turn ending on an empty queue leaves the window alone");
	await handlers.turn_end?.({}, { hasPendingMessages: () => true }); // pi drains the queue right after this
	const f = delivered();
	ok(f.length === 1 && f[0]?.[0].includes("G-done"), "B2: a queued user message makes the turn end flush the notice");
	ok(f[0]?.[1]?.deliverAs === "followUp", "B2: flushed as a followUp");
	await sleep(1700); // past the original window
	ok(delivered().length === 1, "B2: the cancelled timer sends nothing more");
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
	await sleep(4200);
	const f = delivered();
	ok(f.length === 1 && f[0]?.[0].includes("F-done") && !f[0][0].includes("D-done") && !f[0][0].includes("E-done"), "C: the buffer is not stuck after failed flushes");
}

// ── D. size guard: an oversized batch is split, nothing lost ─────────────
{
	sent.length = 0;
	await Promise.all(
		[1, 2, 3, 4, 5, 6].map((i) => run({ command: `sleep 11.${i}; head -c 2100 /dev/zero | tr '\\0' x; echo D${i}` })),
	);
	await sleep(4500); // exits 11.1–11.6 s; the overflow flush ≈ 12.1 s, the held one ≈ 13.6 s
	const f = delivered();
	const notices = (m) => (m.match(/echo D[1-6](?!\d)/g) ?? []).length; // one marker per notice: its own command line
	ok(f.length >= 2, `D: an oversized batch is split (got ${f.length} messages)`);
	ok(f.reduce((n, [m]) => n + notices(m), 0) === 6, "D: nothing lost");
	ok(f.every(([m]) => m.length <= 12_000), "D: no message exceeds the size guard");
	ok(
		f.filter(([m]) => m.startsWith("[autobg] ")).every(([m]) => Number(/^\[autobg\] (\d+) notices/.exec(m)[1]) === notices(m)),
		"D: each batch header counts exactly the notices it carries",
	);
	ok(f.filter(([m]) => notices(m) === 1).every(([m]) => !m.startsWith("[autobg] ")), "D: a lone notice goes out unchanged");
}

// ── F. a steer wake never waits for the window ───────────────────────────
{
	sent.length = 0;
	const pH = run({ command: "sleep 31; echo H-done" }); // exits at 31 s → held until ≈33 s
	await handlers.tool_execution_start({ toolCallId: "s1", toolName: "slow_tool", args: {} }, uiCtx); // stall note at 30 s (1 s ticks)
	await pH; // demoted at 10 s
	await sleep(21_500); // t≈31.5 s: the stall note has fired, the bg notice is still held
	const steer = sent.filter(([, o]) => o?.deliverAs === "steer");
	ok(steer.length === 1 && steer[0]?.[0].includes("slow_tool") && steer[0][0].includes("silent"), "F: the stall note (steer) went out at once");
	ok(delivered().length === 0, "F: …while the follow-up notice was still held");
	await handlers.tool_execution_end({ toolCallId: "s1" }, uiCtx);
	await sleep(2700); // t≈34.2 s: the held notice flushed at ≈33 s
	const f = delivered();
	ok(f.length === 1 && f[0]?.[0].includes("H-done"), "F: the held follow-up still arrives on its window");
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
