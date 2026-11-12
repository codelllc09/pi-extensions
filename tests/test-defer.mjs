#!/usr/bin/env node
/**
 * test-defer.mjs — defer-mode (PI_AUTOBG_BASH=off) tests. Design: docs/defer-mode.md.
 *
 * Cases (each in a spawned child so module-level env state stays isolated):
 *   off        — §1 skipped (no bash registration), notice exactly once
 *   argv-flag  — pi --gondolin implies defer: same §1 skip, notice credits the flag
 *   unset      — default behavior unchanged (bash registered, no notices)
 *   garbage    — invalid value → takeover kept + envIssues announcement
 *   slow-off   — end-to-end: adopted bash gets the stall note at STALL_S (30 s)
 *   slow-unset — differential control: same event, no stall note ever
 *
 * The slow pair runs in parallel (~35 s wall) and is the real proof that
 * §2 adopts bash (SKIP_WATCH.delete) — unref timers are invisible to
 * process._getActiveHandles(), so no cheap handle-count proxy exists.
 *
 * Run: node tests/test-defer.mjs
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ── child mode ───────────────────────────────────────────────────────────
if (process.argv[2] === "--child") {
	const scratch = mkdtempSync(path.join(tmpdir(), "defer-"));
	process.env.PI_TASK_STATUS_DIR = scratch;
	process.env.PI_AUTOBG_DIR = scratch;
	process.env.PI_AUTOBG_TICK_MS = "1000"; // min: 1s tick → fast stall detect

	const mod = await import("../autobg.ts");
	const registered = [];
	const handlers = {};
	const notes = [];
	const wakes = [];
	const pi = {
		on: (ev, h) => (handlers[ev] = h),
		registerCommand: () => {},
		registerTool: (d) => registered.push(d),
		sendUserMessage: (text, opts) => wakes.push([text, opts]),
	};
	mod.default(pi);
	const uiCtx = {
		ui: {
			notify: (m, k) => notes.push([m, k]),
			setStatus: () => {},
			theme: { fg: (_s, x) => x },
		},
		sessionManager: { getSessionId: () => "defer-test" },
	};

	let pass = 0, fail = 0;
	const ok = (cond, name) =>
		cond ? (pass++, console.log(`  ✓ ${name}`)) : (fail++, console.error(`  ✗ ${name}`));
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const hasBash = () => registered.some((t) => t.name === "bash");
	const noticeCount = (frag) => notes.filter(([m]) => m.includes(frag)).length;

	const theCase = process.argv[3];

	// session_start first (mirrors real order; cleanup timers join the baseline)
	await handlers.session_start({}, uiCtx);
	const bashRegistered = hasBash();

	const isDefer = theCase === "off" || theCase === "argv-flag";
	const deferNeedle = theCase === "argv-flag" ? "--gondolin —" : "PI_AUTOBG_BASH=off";

	if (theCase === "off" || theCase === "argv-flag" || theCase === "garbage" || theCase === "unset") {
		console.log(`${theCase}: registration`);
		if (isDefer) {
			ok(!bashRegistered, `${theCase}: no bash tool registered (§1 skipped)`);
			ok(handlers.tool_execution_start !== undefined, `${theCase}: §2 tool_execution_start handler present`);
		} else {
			ok(bashRegistered, `${theCase}: bash tool registered (takeover kept)`);
		}

		console.log(`${theCase}: notices (never silent)`);
		if (isDefer) {
			ok(noticeCount(deferNeedle) === 1, `${theCase}: defer notice exactly once after first session_start`);
			await handlers.session_start({}, uiCtx); // re-entry
			ok(noticeCount(deferNeedle) === 1, `${theCase}: defer notice still exactly once after re-entry`);
			ok(noticeCount("ignored invalid env") === 0, `${theCase}: no invalid-env notice`);
			// §2 smoke: event kinds the adoption path must tolerate (real proof
			// is the slow pair — unref timers defeat cheap handle counting)
			let threw = false;
			try {
				await handlers.tool_execution_start({ toolName: "bash", toolCallId: "t1" }, uiCtx);
				await handlers.tool_execution_start({ toolName: "powershell", toolCallId: "t2" }, uiCtx);
				await handlers.tool_execution_start({ toolName: "bash", toolCallId: "t3", parentToolCallId: "p1" }, uiCtx);
				await handlers.tool_execution_update?.({ toolCallId: "t1" });
				await handlers.tool_execution_end({ toolCallId: "t1", isError: false });
				await handlers.tool_execution_end({ toolCallId: "t2", isError: false });
			} catch (e) {
				threw = true;
				console.error("    smoke threw:", String(e).slice(0, 120));
			}
			ok(!threw, `${theCase}: §2 tolerates bash/powershell/subagent start/update/end events`);
		} else if (theCase === "garbage") {
			ok(noticeCount("ignored invalid env") === 1 && noticeCount("PI_AUTOBG_BASH") >= 1,
				"garbage: invalid-env notice reports PI_AUTOBG_BASH");
			ok(noticeCount("PI_AUTOBG_BASH=off") === 0, "garbage: no defer notice");
		} else {
			ok(noticeCount("ignored invalid env") === 0 && noticeCount("PI_AUTOBG_BASH=off") === 0,
				"unset: no notices at all");
		}
	}

	if (theCase.startsWith("slow")) {
		console.log(`${theCase}: differential stall proof (STALL_S=30, window 45 s)`);
		const t0 = Date.now();
		await handlers.tool_execution_start({ toolName: "bash", toolCallId: "s1" }, uiCtx);
		// no tool_execution_update → lastActivityAt frozen → stall eligible at ~30 s
		let sawStall = false;
		while (Date.now() - t0 < 45_000) {
			await sleep(1000);
			if (noticeCount("Tool bash has run") > 0 || wakes.some(([m]) => m.includes("bash"))) { sawStall = true; break; }
		}
		if (theCase === "slow-off") {
			ok(sawStall, "adopted bash got the stall note within 45 s (§2 adoption works)");
		} else {
			ok(!sawStall, "unset: same event, no stall note in 45 s (SKIP_WATCH still shields bash)");
		}
		await handlers.tool_execution_end({ toolCallId: "s1", isError: false });
	}

	rmSync(scratch, { recursive: true, force: true });
	console.log(`${theCase}: ${pass} passed, ${fail} failed`);
	process.exit(fail === 0 ? 0 : 1);
}

// ── parent mode ──────────────────────────────────────────────────────────
const fast = ["off", "argv-flag", "unset", "garbage"];
const slow = ["slow-off", "slow-unset"];

const runCase = (c, extraEnv = {}) =>
	new Promise((resolve) => {
		const bashEnv = { off: "off", garbage: "garbage", "slow-off": "off" }[c]; // argv-flag/unset/slow-unset: delete
		const env = { ...process.env, ...extraEnv, PI_AUTOBG_BASH: bashEnv ?? "" };
		if (bashEnv === undefined) delete env.PI_AUTOBG_BASH;
		if (c === "slow-off" || c === "slow-unset") env.PI_AUTOBG_STALL_S = "30";
		const extraArgs = c === "argv-flag" ? ["--gondolin"] : [];
		const p = spawn(process.execPath, [fileURLToPath(import.meta.url), "--child", c, ...extraArgs], {
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "", err = "";
		p.stdout.on("data", (d) => (out += d));
		p.stderr.on("data", (d) => (err += d));
		p.on("close", (code) => resolve({ c, out, err, code }));
	});

let failed = 0;
for (const c of fast) {
	const r = await runCase(c);
	process.stdout.write(r.out);
	process.stderr.write(r.err);
	if (r.code !== 0) failed++;
}
console.log("slow pair (parallel, ~40 s)...");
const results = await Promise.all(slow.map((c) => runCase(c)));
for (const r of results) {
	process.stdout.write(r.out);
	process.stderr.write(r.err);
	if (r.code !== 0) failed++;
}
console.log(failed === 0 ? "defer-mode: all cases passed" : `defer-mode: ${failed} case(s) failed`);
process.exit(failed === 0 ? 0 : 1);
