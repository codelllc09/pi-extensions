// pi calls the default export below to register the command, tool and session events.
// Refresh reads the status files and shows recent tasks in the footer.
// The watchdog also checks hidden tasks, but autobg handles its own reminders.

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Numeric settings below the minimum use the default. Larger values stop at the maximum.
const envIssues: string[] = [];

function envNum(name: string, def: number, min: number, max: number): number {
	const raw = process.env[name];
	if (raw === undefined) return def;
	if (raw.trim() === "") {
		envIssues.push(`${name}="" → ${def}`);
		return def;
	}
	const v = Number(raw);
	if (!Number.isFinite(v)) {
		envIssues.push(`${name}="${raw}" not a number → ${def}`);
		return def;
	}
	if (v < min) {
		envIssues.push(`${name}=${raw} below min ${min} → ${def}`);
		return def;
	}
	if (v > max) {
		envIssues.push(`${name}=${raw} above max ${max} → clamped to ${max}`);
		return max;
	}
	return v;
}

const STATUS_DIR = process.env.PI_TASK_STATUS_DIR
	? process.env.PI_TASK_STATUS_DIR.replace(/^~/, os.homedir())
	: path.join(os.homedir(), ".pi", "agent", "status");

const STATUS_KEY = "task-progress";
const MAX_TASKS = envNum("PI_TASK_MAX", 3, 1, 20);
const REFRESH_MS = envNum("PI_TASK_REFRESH_MS", 5000, 500, 600_000);
const HIDE_AFTER_S = envNum("PI_TASK_HIDE_MIN", 30, 1, 1440) * 60;
const STALE_AFTER_S = envNum("PI_TASK_STALE_SEC", 180, 5, 86_400);
const WAKE_ENABLED = (process.env.PI_TASK_WAKE ?? "1") !== "0";
const WAKE_AFTER_S = envNum("PI_TASK_WAKE_MIN", 5, 1, 1440) * 60;
const MAX_FILE_BYTES = envNum("PI_TASK_MAX_FILE_KB", 64, 1, 4096) * 1024;
const MAX_FILES = envNum("PI_TASK_MAX_FILES", 200, 1, 10_000);

const BAD_AFTER_TICKS = 5; // failed reads before a warning
const FAIL_NOTIFY_EVERY = 3; // notify on every Nth consecutive refresh failure
const BACKOFF_MS = 30_000; // refresh cadence while repeatedly failing
const MAX_NUDGES_PER_TICK = 1; // watchdog flood control
const MAX_ANNOUNCE_PER_TICK = 3; // problem-file announcements per tick

type Task = {
	id?: string;
	label?: string;
	done?: number;
	total?: number;
	note?: string;
	updated?: number;
	/** Session ID of the owner, if known. */
	owner?: string;
	/** Skip stale reminders for "bg" tasks. autobg watches their logs. */
	kind?: string;
	/** Optional unit displayed in the task listing. */
	unit?: string;
};

type BadFile = { why: string; count: number };

function nowSec(): number {
	return Math.floor(Date.now() / 1000);
}

// Treat an unknown or nonpositive total as zero progress.
function pctOf(t: Task): number {
	const total = t.total ?? 0;
	if (total <= 0) return 0;
	const done = Math.min(t.done ?? 0, total);
	return Math.round((done / total) * 100);
}

function isDone(t: Task): boolean {
	return (t.total ?? 0) > 0 && (t.done ?? 0) >= (t.total ?? 0);
}

function isStale(t: Task): boolean {
	if (!t.updated || isDone(t)) return false;
	return nowSec() - t.updated > STALE_AFTER_S;
}

// A queued reminder can arrive late. Include the local time and UTC offset.
function stampNow(): string {
	const d = new Date();
	const p = (x: number) => String(x).padStart(2, "0");
	const off = -d.getTimezoneOffset(); // minutes east of UTC (ISO sign)
	const sign = off >= 0 ? "+" : "-";
	const a = Math.abs(off);
	return (
		`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
		`T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
		`${sign}${p(Math.floor(a / 60))}:${p(a % 60)}`
	);
}

function isVisible(t: Task): boolean {
	return !t.updated || nowSec() - t.updated <= HIDE_AFTER_S;
}

function bumpBad(bad: Map<string, BadFile>, file: string, why: string): void {
	const e = bad.get(file);
	if (e) {
		e.count++;
		e.why = why;
	} else {
		bad.set(file, { why, count: 1 });
	}
}

// A missing directory means no tasks. Report other directory errors to the caller.
// Count repeated failures for each file until it reads correctly or disappears.
async function readStatusDir(bad: Map<string, BadFile>): Promise<{ tasks: Task[]; truncated: number; dirError?: string }> {
	const tasks: Task[] = [];
	let names: string[];
	try {
		names = await fsp.readdir(STATUS_DIR);
	} catch (e) {
		// The first task may not have created the directory yet.
		const code = (e as NodeJS.ErrnoException)?.code ?? "";
		if (code !== "ENOENT") return { tasks, truncated: 0, dirError: `${code || "ERR"}: ${String(e).slice(0, 80)}` };
		bad.clear();
		return { tasks, truncated: 0 };
	}
	const jsons = names.filter((n) => n.endsWith(".json"));
	const truncated = Math.max(0, jsons.length - MAX_FILES);
	const nameSet = new Set(jsons);
	for (const k of [...bad.keys()]) if (!nameSet.has(k)) bad.delete(k);

	for (const n of jsons.slice(0, MAX_FILES)) {
		const fp = path.join(STATUS_DIR, n);
		try {
			const st = await fsp.stat(fp);
			if (st.size > MAX_FILE_BYTES) {
				bumpBad(bad, n, `oversized ${st.size} B > ${MAX_FILE_BYTES} B`);
				continue;
			}
			const t = JSON.parse(await fsp.readFile(fp, "utf-8")) as Task;
			if (typeof t.done === "number" && typeof t.total === "number") {
				bad.delete(n);
				if (!t.id) t.id = path.basename(n, ".json");
				tasks.push(t);
			} else {
				bumpBad(bad, n, "JSON lacks numeric done/total");
			}
		} catch {
			// A writer may still be writing the JSON. Warn only after repeated failures.
			bumpBad(bad, n, "unreadable / invalid JSON");
		}
	}
	tasks.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
	return { tasks, truncated };
}

let dirEnsured = false;

/** Atomic status write (tmp + rename), per the documented convention. */
async function writeStatusAtomic(t: Task): Promise<void> {
	if (!dirEnsured) {
		await fsp.mkdir(STATUS_DIR, { recursive: true });
		dirEnsured = true;
	}
	const fp = path.join(STATUS_DIR, `${t.id}.json`);
	const tmp = `${fp}.${process.pid}.tmp`;
	try {
		await fsp.writeFile(tmp, JSON.stringify(t));
		await fsp.rename(tmp, fp);
	} catch (e) {
		dirEnsured = false; // dir may have vanished — re-ensure next time
		throw e;
	}
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function toolError(msg: string) {
	return { content: [{ type: "text" as const, text: `ERROR: ${msg}` }], details: {}, isError: true };
}

// Check common CLI locations once when pi loads the extension.
function resolveCli(): string {
	const cands = [
		path.join(os.homedir(), ".pi", "agent", "scripts", "task_status.py"),
		path.join(os.homedir(), ".pi", "agent", "npm", "node_modules", "pi-taskwatcher", "scripts", "task_status.py"),
		path.join(os.homedir(), ".pi", "agent", "npm", "node_modules", "pi-task-status", "scripts", "task_status.py"), // pre-rename installs
	];
	for (const c of cands) {
		try {
			fs.accessSync(c);
			return c;
		} catch {
			/* try next */
		}
	}
	return cands[0]; // Fallback path for the example in the tool result.
}

export default function (pi: ExtensionAPI) {
	// Each extension instance tracks its own refreshes and reminders.
	let refreshTimer: ReturnType<typeof setTimeout> | undefined;
	let uiCtx: any;
	let lastLine = "";
	let inFlight = false;
	let consecFails = 0;
	let mySession: string | undefined;
	const badFiles = new Map<string, BadFile>();
	const announcedBad = new Set<string>();
	const announcedNoown = new Set<string>(); // ownerless tasks already announced
	const announcedTrunc = new Set<string>(); // single-element use: dir truncation
	let announcedDirErr = false; // dir-level read failure: announce once per episode
	const nudgedFor = new Map<string, number>(); // id → task.updated at nudge time
	const wakeFailAnnounced = new Set<string>();
	const cliPath = resolveCli();

	// Without a session ID, or with isolation disabled, all tasks are eligible.
	const isolationOn = () => !!mySession && (process.env.PI_TASK_ISOLATION ?? "1") !== "0";
	const showOwnerless = () => (process.env.PI_TASK_SHOW_OWNERLESS ?? "0") === "1";
	/** True when this session may display/nudge the task. */
	const ownTask = (t: Task) =>
		!isolationOn() || t.owner === mySession || (!t.owner && showOwnerless());
	// Set the owner on creation, replacement or an automatic claim before a reminder.
	// Updating an existing task with bump leaves its owner unchanged.
	const stampOwner = (t: Task) => {
		if (isolationOn() && !t.owner) t.owner = mySession;
	};

	const safeNotify = (ctx: any, msg: string, kind: "info" | "warning" | "error" = "info") => {
		try {
			ctx?.ui?.notify?.(msg, kind);
		} catch {
			/* notification must never take the loop down */
		}
	};

	// Build the footer from the most recently updated visible tasks.
	const renderTasks = (ctx: any, visibleTasks: Task[]) => {
		const tasks = visibleTasks.slice(0, MAX_TASKS);
		if (tasks.length === 0) {
			if (lastLine !== "") {
				try {
					ctx.ui.setStatus(STATUS_KEY, undefined);
				} catch {
					/* ctx invalidated */
				}
				lastLine = "";
			}
			return;
		}
		const theme = ctx.ui.theme;
		const parts = tasks.map((t) => {
			const done = t.done ?? 0;
			const total = t.total ?? 0;
			const doneNow = isDone(t);
			const marker = doneNow ? theme.fg("success", "✓") : theme.fg("accent", "◆");
			const label = theme.fg(doneNow ? "dim" : "text", t.label ?? t.id ?? "task");
			const counts = theme.fg(doneNow ? "success" : "dim", ` ${done}/${total} ${pctOf(t)}%`);
			const note = t.note ? theme.fg("dim", ` · ${t.note}`) : "";
			const warn = isStale(t) ? theme.fg("warning", " · stale") : "";
			return `${marker} ${label}${counts}${note}${warn}`;
		});
		const line = parts.join(theme.fg("dim", "   "));
		if (line !== lastLine) {
			// Skip identical updates to avoid needless TUI redraws
			try {
				ctx.ui.setStatus(STATUS_KEY, line);
			} catch {
				/* ctx invalidated */
			}
			lastLine = line;
		}
	};

	// Check all eligible tasks, even those hidden by age or the footer limit.
	// After a successful reminder, wait for the task's updated timestamp to change.
	const wakeStale = async (ctx: any, ownTasks: Task[]) => {
		if (!WAKE_ENABLED || typeof pi.sendUserMessage !== "function") return;
		let sent = 0;
		const alive = new Set<string>();
		for (const t of ownTasks) {
			const id = t.id ?? "";
			if (!id) continue;
			alive.add(id);
			if (isDone(t) || !t.updated) continue;
			if (t.kind === "bg") continue; // autobg owns the wake for bg tasks
			if (!ownTask(t)) continue; // foreign conversations handle their own
			const idleS = nowSec() - t.updated;
			if (idleS < WAKE_AFTER_S) continue;
			if (nudgedFor.get(id) === t.updated) continue; // already nudged at this level
			if (sent >= MAX_NUDGES_PER_TICK) continue; // leave other tasks for later refreshes
			// With PI_TASK_SHOW_OWNERLESS=1, try to claim the task before sending.
			// Another session can still race us between the write and the check.
			if (isolationOn() && !t.owner) {
				try {
					stampOwner(t);
					await writeStatusAtomic(t);
					const reread = JSON.parse(await fsp.readFile(path.join(STATUS_DIR, `${id}.json`), "utf-8")) as Task;
					if (reread.owner && reread.owner !== mySession) continue; // lost the race
				} catch {
					/* claim failed: nudge anyway — degraded but visible */
				}
			}
			const label = t.label ?? id;
			const counts = (t.total ?? 0) > 0 ? ` ${t.done ?? 0}/${t.total}` : "";
			const note = t.note ? ` · ${t.note}` : "";
			const min = Math.max(1, Math.round(idleS / 60));
			try {
				pi.sendUserMessage(
					`⚠️ [task-status] "${label}"${counts}${note} ` +
						`has shown no progress for ${min} min (as of ${stampNow()}). ` +
						"NOTE: this notice was queued while the agent was busy " +
						"and may be STALE — first re-check the current state " +
						`(read ${path.join(STATUS_DIR, `${id}.json`)} or run /task-status) ` +
						"before acting; if the task has since progressed or completed, " +
						"ignore it and move on. " +
						"If genuinely stalled: check the process (ps aux | grep …) " +
						"and its logs for the stall cause, " +
						"then resume reporting with task_progress. " +
						"If it finished silently or was abandoned: " +
						`close it out with task_progress {"action":"done"|"remove","id":"${id}"}.`,
					{ deliverAs: "followUp" },
				);
				nudgedFor.set(id, t.updated);
				sent++;
			} catch (e) {
				if (!wakeFailAnnounced.has(id)) {
					wakeFailAnnounced.add(id);
					safeNotify(ctx, `[task-status] watchdog nudge for "${id}" failed: ${String(e).slice(0, 120)}`, "error");
				}
			}
		}
		for (const id of [...nudgedFor.keys()]) {
			if (!alive.has(id)) nudgedFor.delete(id);
		}
	};

	// Warn once per filename after repeated failures. Limit warnings per refresh.
	const announceProblems = (ctx: any, truncated: number) => {
		let announced = 0;
		for (const [file, e] of badFiles) {
			if (e.count < BAD_AFTER_TICKS || announcedBad.has(file) || announced >= MAX_ANNOUNCE_PER_TICK) continue;
			announcedBad.add(file);
			announced++;
			safeNotify(ctx, `[task-status] ignoring ${file}: ${e.why} (×${e.count} ticks) — see /task-status`, "error");
		}
		if (truncated > 0 && !announcedTrunc.has("t")) {
			announcedTrunc.add("t");
			safeNotify(ctx, `[task-status] ${truncated} status file(s) beyond PI_TASK_MAX_FILES=${MAX_FILES} are not being read`, "error");
		}
	};

	// Explain how to claim active ownerless tasks. Older and finished tasks
	// stay in /task-status without triggering a warning.
	const announceUnattributed = (ctx: any, allTasks: Task[]) => {
		if (!isolationOn() || showOwnerless()) return;
		let announced = 0;
		const present = new Set<string>();
		for (const t of allTasks) {
			const id = t.id ?? "";
			if (!id) continue;
			if (t.owner) { present.add(id); continue; }
			present.add(id);
			if (announcedNoown.has(id) || announced >= MAX_ANNOUNCE_PER_TICK) continue;
			if (isDone(t) || (t.total ?? 0) <= 0 || !isVisible(t)) continue;
			announcedNoown.add(id);
			announced++;
			const counts = (t.total ?? 0) > 0 ? ` ${t.done ?? 0}/${t.total}` : "";
			const note = t.note ? ` · ${t.note}` : "";
			safeNotify(
				ctx,
				`[task-status] un-attributed task "${t.label ?? id}"${counts}${note} ` +
					"— not shown or watched in this session. " +
					`If it belongs here: /task-status claim ${id} · ` +
					"otherwise it's another conversation's (legacy writer). " +
					"Full list: /task-status",
				"warning",
			);
		}
		for (const id of [...announcedNoown.keys()]) {
			if (!present.has(id)) announcedNoown.delete(id); // file gone → re-arm
		}
	};

	// Use the same task list for the footer, reminders and warnings.
	const refresh = async (ctx: any) => {
		if (inFlight) return; // never overlap passes
		inFlight = true;
		;(globalThis as any).__taskStatusTestHook?.("refresh"); // Tests count refresh attempts here.
		try {
			const { tasks, truncated, dirError } = await readStatusDir(badFiles);
			consecFails = 0;
			if (dirError) {
				if (!announcedDirErr) {
					announcedDirErr = true;
					safeNotify(ctx, `[task-status] cannot read ${STATUS_DIR} (${dirError}) — progress chips inactive; see /task-status`, "error");
				}
			} else if (announcedDirErr) {
					announcedDirErr = false; // recovered → re-arm for the next episode
			}
			announceUnattributed(ctx, tasks);
			const ownTasks = tasks.filter(ownTask);
			const visibleTasks = ownTasks.filter(isVisible);
			announceProblems(ctx, truncated);
			renderTasks(ctx, visibleTasks);
			await wakeStale(ctx, ownTasks);
		} catch (e) {
			// Unexpected refresh errors use the retry delay after repeated failures.
			consecFails++;
			if (consecFails % FAIL_NOTIFY_EVERY === 0) {
				safeNotify(
					ctx,
					`[task-status] refresh failed ${consecFails}× (${String(e).slice(0, 120)}) — backing off to ${BACKOFF_MS / 1000}s`,
					"error",
				);
			}
		} finally {
			inFlight = false;
		}
	};

	// Schedule the next poll after this refresh finishes.
	let stopped = false;
	const schedule = (ctx: any, immediate = false) => {
		if (stopped) return; // session_shutdown must be final — no zombie re-arm
		if (refreshTimer) clearTimeout(refreshTimer);
		const delay = consecFails >= FAIL_NOTIFY_EVERY ? BACKOFF_MS : REFRESH_MS;
		refreshTimer = setTimeout(async () => {
			await refresh(ctx);
			schedule(ctx);
		}, immediate ? 0 : delay);
		refreshTimer.unref?.(); // a leaked timer must never keep the process alive
	};

	pi.on("session_start", async (_event, ctx) => {
		uiCtx = ctx;
		try {
			mySession = ctx?.sessionManager?.getSessionId?.();
		} catch {
			mySession = undefined; // No session ID to filter by.
		}
		// Defensive re-arm: repeated session_start must not stack timers
		schedule(ctx, true);
		if (envIssues.length > 0) {
			safeNotify(ctx, `[task-status] ignored invalid env: ${envIssues.join("; ")}`, "error");
		}
	});

	pi.on("session_shutdown", async () => {
		stopped = true; // beats the race: a callback mid-flight cannot re-arm
		if (refreshTimer) {
			clearTimeout(refreshTimer);
			refreshTimer = undefined;
		}
	});

	pi.registerCommand("task-status", {
		description: "Show background task progress; 'clear' removes all status files",
		handler: async (args: string, ctx: any) => {
			const arg = (args ?? "").trim();
			const sub = arg.split(/\s+/);
			if (arg === "clear") {
				let n = 0;
				try {
					for (const f of await fsp.readdir(STATUS_DIR)) {
						if (!f.endsWith(".json")) continue;
						try {
							await fsp.unlink(path.join(STATUS_DIR, f));
							n++;
						} catch {
							/* count what we could remove */
						}
					}
				} catch {
					/* No files could be listed. */
				}
				badFiles.clear();
				announcedBad.clear();
				announcedNoown.clear();
				announcedTrunc.clear();
				await refresh(ctx);
				ctx.ui.notify(`Removed ${n} task status file(s)`, "info");
				return;
			}

			// Claim sets the owner to this session. Release removes the owner.
			if ((sub[0] === "claim" || sub[0] === "release") && sub[1]) {
				const id = sub[1];
				if (!ID_RE.test(id)) {
					ctx.ui.notify(`invalid id "${id}"`, "error");
					return;
				}
				if (!mySession) {
					ctx.ui.notify("claim needs a session id (isolation unavailable)", "error");
					return;
				}
				let t: Task | undefined;
				try {
					t = JSON.parse(await fsp.readFile(path.join(STATUS_DIR, `${id}.json`), "utf-8")) as Task;
				} catch {
					t = undefined;
				}
				if (!t || typeof t.done !== "number" || typeof t.total !== "number") {
					ctx.ui.notify(`no readable task "${id}" — see /task-status`, "error");
					return;
				}
				if (sub[0] === "claim") {
					if (t.owner && t.owner !== mySession) {
						ctx.ui.notify(`"${id}" belongs to another conversation — claim only works on [ownerless] rows`, "error");
						return;
					}
					t.owner = mySession;
					await writeStatusAtomic(t);
					await refresh(ctx);
					ctx.ui.notify(`claimed "${id}" — its chip now belongs to this conversation`, "info");
				} else {
					delete t.owner; // give it back to ownerless
					await writeStatusAtomic(t);
					await refresh(ctx);
					ctx.ui.notify(`released "${id}" — ownerless again (hidden here unless PI_TASK_SHOW_OWNERLESS=1)`, "info");
				}
				return;
			}

			await refresh(ctx);
			const { tasks, truncated, dirError } = await readStatusDir(badFiles);
			const rows: string[] = [];
			if (tasks.length === 0 && badFiles.size === 0) {
				rows.push(`No task statuses (dir: ${STATUS_DIR})`);
			}
			for (const t of tasks) {
				const stale = isStale(t) ? " [stale]" : "";
				const hid = t.updated && nowSec() - t.updated > HIDE_AFTER_S ? " [hidden]" : "";
				const other = t.owner && mySession && t.owner !== mySession ? " [other]" : "";
				const noown = !t.owner && mySession ? " [ownerless]" : "";
				const unit = t.unit ? t.unit : "";
				const note = t.note ? `  ${t.note}` : "";
				rows.push(`${isDone(t) ? "✓" : "◆"} ${t.label ?? t.id}  ${t.done}/${t.total}${unit} ${pctOf(t)}%${stale}${hid}${other}${noown}${note}`);
			}
			if (mySession && tasks.some((t) => !t.owner)) {
				rows.push("  ℹ ownerless rows: /task-status claim <id> to adopt into this conversation");
			}
			if (badFiles.size > 0) {
				rows.push("");
				rows.push("Problem files:");
				for (const [file, e] of badFiles) rows.push(`  ✗ ${file} — ${e.why} (×${e.count})`);
			}
			if (dirError) rows.push(`  ✗ status dir unreadable: ${dirError}`);
			if (truncated > 0) rows.push(`  ⚠ ${truncated} file(s) beyond PI_TASK_MAX_FILES=${MAX_FILES} unread`);
			if (envIssues.length > 0) rows.push(`  ⚠ env ignored: ${envIssues.join("; ")}`);
			ctx.ui.notify(rows.join("\n"), "info");
		},
	});

	// The model uses task_progress to read and update the same status files.
	pi.registerTool({
		name: "task_progress",
		label: "Task Progress",
		description:
			"Live footer progress bar for long-running batch work " +
			"(transcription, media conversion, downloads, multi-item loops). " +
			"Call action=set BEFORE launching the job; " +
			"per-unit updates must come from inside the running script " +
			"(tools cannot fire mid-script) — " +
			"the set result contains the exact wiring recipe; " +
			"call action=done when finished.",
		promptSnippet: "task_progress — live footer progress bar for long-running batch tasks (set/bump/done/remove)",
		promptGuidelines: [
			"Before launching any long-running batch job " +
				"(transcription, media conversion, batch downloads, " +
				"multi-item processing loops), " +
				"call task_progress with action=set so the user gets a live footer progress bar; " +
				"wire per-unit updates into the script itself " +
				"(task_status.py bump or direct JSON writes — recipe in the set result); " +
				"call action=done when the job finishes.",
			"Un-attributed tasks (no owner) are invisible in this session. " +
				"If a task result notes a task is un-attributed " +
				"and THIS conversation created or dispatches it " +
				"(e.g. before an upgrade), adopt it with task_progress action=claim; " +
				"never claim another conversation's task.",
		],
		parameters: Type.Object({
			action: Type.Union(
				[Type.Literal("set"), Type.Literal("bump"), Type.Literal("done"), Type.Literal("remove"), Type.Literal("claim"), Type.Literal("release")],
				{ description: "set = create/replace task; bump = done += n; done = mark complete; remove = delete status file; claim = adopt an un-attributed task into this conversation (only ones this conversation created/dispatched, e.g. pre-upgrade tasks — never another conversation's); release = strip owner" },
			),
			id: Type.String({ description: "unique task id, filename-safe [A-Za-z0-9._-] (e.g. asr-batch); becomes the status filename" }),
			label: Type.Optional(Type.String({ description: "footer display name (≤12 chars advised; default = id or previous label)" })),
			total: Type.Optional(Type.Number({ description: "total units (required for set; also creates/updates on bump/done)", minimum: 1 })),
			done: Type.Optional(Type.Number({ description: "set: initial completed count (default 0)", minimum: 0 })),
			n: Type.Optional(Type.Number({ description: "bump: increment per call (default 1)", minimum: 1 })),
			note: Type.Optional(Type.String({ description: "short suffix after counts, e.g. \"RTF 0.06 · 3.4h left\" (≤24 chars advised)" })),
		}),
		async execute(_toolCallId, params) {
			const id = String(params.id ?? "").trim();
			if (!ID_RE.test(id)) {
				return toolError(`invalid id "${id}" — use filename-safe [A-Za-z0-9][A-Za-z0-9._-]{0,63}`);
			}
			let prev: Task | undefined;
			try {
				const parsed = JSON.parse(await fsp.readFile(path.join(STATUS_DIR, `${id}.json`), "utf-8")) as Task;
				// Only use existing counts when both done and total are numbers.
				if (typeof parsed.done === "number" && typeof parsed.total === "number") prev = parsed;
			} catch {
				prev = undefined; // Treat missing or unreadable data as absent.
			}
			const fp = path.join(STATUS_DIR, `${id}.json`);
			let text: string;

			switch (params.action) {
				case "set": {
					const total = params.total;
					if (!total || total < 1) return toolError('action "set" requires total >= 1');
					const label = params.label ?? prev?.label ?? id;
					const done = Math.max(0, Math.min(params.done ?? prev?.done ?? 0, total));
					const t: Task = { id, label, done, total, updated: nowSec() };
					if (params.note) t.note = params.note;
					stampOwner(t);
					try {
						await writeStatusAtomic(t);
					} catch (e) {
						return toolError(`cannot write status file ${fp}: ${String(e).slice(0, 160)}`);
					}
					await refresh(uiCtx);
					const ownerField = t.owner ? `,"owner":"${t.owner}"` : "";
					text = [
						`✓ Progress chip live in footer: ◆ ${label} ${done}/${total} ${Math.round((done / total) * 100)}%`,
						``,
						`A tool call cannot fire mid-script — wire live updates into the job itself:`,
						`  per completed unit, inside the script, run ONE of:`,
						`    python3 ${cliPath} bump --id ${id}${t.owner ? ` --owner ${t.owner}` : ""}`,
						`    or update the JSON in place with jq (PRESERVES owner — plain > redirects drop it):`,
								`  jq --argjson d N --argjson u $(date +%s) '.done=$d|.updated=$u' ${fp} > ${fp}.tmp && mv ${fp}.tmp ${fp}`,
								`  (rewriting the full object by hand is only OK with EVERY field kept — owner included:`,
								`   {"id":"${id}","label":"${label}","done":N,"total":${total}${ownerField},"updated":...}; a partial overwrite`,
								`   silently strips owner and the task goes invisible to this conversation's watchdog)`,
						`When finished: task_progress {"action":"done","id":"${id}"} (✓ green; auto-hides 30 min after last update; >${STALE_AFTER_S}s idle shows "· stale").`,
						`Watchdog: if this task shows no update for ${Math.round(WAKE_AFTER_S / 60)} min, the extension wakes the agent (queued, never interrupts) to investigate — script-side bumps keep it quiet.`,
					].join("\n");
					break;
				}
				case "bump": {
					let t = prev;
					if (!t) {
						if (params.total && params.total >= 1) {
							t = { id, label: params.label ?? id, done: 0, total: params.total };
							stampOwner(t); // creation path only
						} else return toolError(`unknown task "${id}" — call action "set" first (or pass total to create it here)`);
					}
					if (params.total && params.total >= 1) t.total = params.total;
					if (params.label) t.label = params.label;
					if (params.note) t.note = params.note;
					const step = params.n && params.n >= 1 ? params.n : 1;
					t.done = Math.min((t.done ?? 0) + step, t.total ?? (t.done ?? 0) + step);
					t.updated = nowSec();
					try {
						await writeStatusAtomic(t);
					} catch (e) {
						return toolError(`cannot write status file ${fp}: ${String(e).slice(0, 160)}`);
					}
					await refresh(uiCtx);
					text = isDone(t)
						? `✓ ${t.label}: ${t.done}/${t.total} — complete (call action=done or remove to close out)`
						: `◆ ${t.label}: ${t.done}/${t.total} ${pctOf(t)}%`;
					break;
				}
				case "done": {
					let t = prev;
					if (!t) {
						if (params.total && params.total >= 1) t = { id, label: params.label ?? id, done: params.total, total: params.total };
						else return toolError(`unknown task "${id}" — call action "set" first`);
					}
					t.done = t.total ?? params.total ?? 0;
					if (params.note) t.note = params.note;
					t.updated = nowSec();
					try {
						await writeStatusAtomic(t);
					} catch (e) {
						return toolError(`cannot write status file ${fp}: ${String(e).slice(0, 160)}`);
					}
					await refresh(uiCtx);
					text = `✓ ${t.label}: ${t.done}/${t.total} — complete (chip auto-hides after ${Math.round(HIDE_AFTER_S / 60)} min)`;
					break;
				}
				case "remove": {
					try {
						await fsp.unlink(fp);
					} catch (e) {
						if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") {
							return toolError(`cannot remove status file ${fp}: ${String(e).slice(0, 160)}`);
						}
						/* already gone: fine */
					}
					await refresh(uiCtx);
					text = `removed status for "${id}"`;
					break;
				}
				case "claim": {
					if (!mySession) return toolError("claim needs a session id (isolation unavailable in this session)");
					if (!prev || typeof prev.done !== "number" || typeof prev.total !== "number") {
						return toolError(`no readable task "${id}" — create it with action=set first`);
					}
					if (prev.owner && prev.owner !== mySession) {
						return toolError(`"${id}" belongs to another conversation — claim only un-attributed tasks (or your own)`);
					}
					prev.owner = mySession;
					try {
						await writeStatusAtomic(prev);
					} catch (e) {
						return toolError(`cannot write status file ${fp}: ${String(e).slice(0, 160)}`);
					}
					await refresh(uiCtx);
					text = `claimed "${id}" — its chip and watchdog now belong to this conversation`;
					break;
				}
				case "release": {
					if (!prev) return toolError(`no such task "${id}"`);
					delete prev.owner;
					try {
						await writeStatusAtomic(prev);
					} catch (e) {
						return toolError(`cannot write status file ${fp}: ${String(e).slice(0, 160)}`);
					}
					await refresh(uiCtx);
					text = `released "${id}" — ownerless again (hidden here unless PI_TASK_SHOW_OWNERLESS=1)`;
					break;
				}
				default:
					return toolError(`unknown action "${params.action}"`);
			}
			// A bump or completion can leave a task ownerless. Offer an explicit claim.
			if (
				prev &&
				!prev.owner &&
				isolationOn() &&
				!showOwnerless() &&
				(params.action === "bump" || params.action === "done")
			) {
				text +=
					`\nNOTE: "${id}" is un-attributed in this session ` +
					"— its chip/watchdog are inactive here. " +
					"If THIS conversation created or dispatches it (e.g. pre-upgrade), " +
					`adopt: task_progress {"action":"claim","id":"${id}"}.`;
			}
			return { content: [{ type: "text" as const, text }], details: {} };
		},
	});
}
