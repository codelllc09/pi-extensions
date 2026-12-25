// pi calls taskwatcher below to register session events, a command and a tool.
// The footer shows recent progress. Hidden tasks can still trigger reminders.

import * as fs from "node:fs/promises";
import { accessSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Type, type Static } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { STATUS_DIR, statusPath, type Task, withTaskLock, writeStatusAtomic } from "./task-files.ts";

// 1. Connect the plugin to pi

// In-flight commands keep their original watcher, even after a restart.
export default function taskwatcher(pi: ExtensionAPI) {
	let watcher = new TaskWatcher(pi);
	// An SDK client can switch IDs between bindings and invoke tools immediately.
	function watcherFor(ctx: ExtensionContext, start = false) {
		if (!start && (!ctx || watcher.stopped)) return watcher;
		const id = sessionIdOf(ctx);
		// Pi creates a new context on every bind, even for the same session.
		if (!watcher.canBind(ctx, id)) {
			watcher.stop();
			watcher = new TaskWatcher(pi);
		}
		if (start) watcher.start(ctx, id);
		else if (!watcher.context) watcher.unbound ??= { ctx, id };
		return watcher;
	}

	pi.on("session_start", (_event, ctx) => { watcherFor(ctx, true); });
	pi.on("session_shutdown", () => watcher.stop());

	// The user types /task-status. The model calls task_progress.
	pi.registerCommand("task-status", {
		description: "Show background task progress; 'clear' removes all status files",
		handler: (args, ctx) => watcherFor(ctx).handleCommand(args, ctx),
	});
	pi.registerTool({
		...progressTool,
		execute: (_callId, params, _signal, _onUpdate, ctx) => watcherFor(ctx).handleTool(params),
	});
}

function sessionIdOf(ctx: ExtensionContext) {
	try {
		return ctx.sessionManager?.getSessionId();
	} catch {
		return undefined; // Some hosts have no session ID.
	}
}

class TaskWatcher {
	// 2. Start and stop polling

	pi: ExtensionAPI;
	context?: ExtensionContext;
	sessionId?: string;
	timer?: NodeJS.Timeout;
	refreshing?: Promise<void>;
	consecutiveFailures = 0;

	constructor(pi: ExtensionAPI) {
		this.pi = pi;
	}

	stopped = false;

	// The SDK can run tools and commands before session_start. Track their
	// lifetime without starting polling, assigning owners or painting a UI.
	unbound?: { ctx: ExtensionContext; id?: string };

	get closed() {
		if (this.stopped) return true;
		// SDK disposal invalidates the context. A direct manager switch only
		// changes its ID, possibly while an earlier write waits for the lock.
		const ctx = this.context ?? this.unbound?.ctx;
		if (!ctx) return false;
		try {
			void ctx.sessionManager;
			const id = this.context ? this.sessionId : this.unbound?.id;
			return sessionIdOf(ctx) !== id;
		} catch {
			return true;
		}
	}

	private checkOpen = () => {
		if (this.closed) throw new Error("task session closed");
	};

	canBind(ctx: ExtensionContext, id?: string) {
		if (this.closed) return false;
		const previous = this.context ?? this.unbound?.ctx;
		if (!previous) return true;
		const previousId = this.context ? this.sessionId : this.unbound?.id;
		return previous.sessionManager === ctx.sessionManager && previousId === id;
	}

	start(ctx: ExtensionContext, id?: string) {
		this.unbound = undefined;
		this.context = ctx;
		this.sessionId = id;
		this.lastFooter = undefined;
		this.scheduleRefresh(0);
		if (envIssues.length) {
			notify(ctx, `[task-status] ignored invalid env: ${envIssues.join("; ")}`, "error");
		}
	}

	stop() {
		this.stopped = true;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.context = undefined;
		this.unbound = undefined;
	}

	scheduleRefresh(delay: number) {
		clearTimeout(this.timer);
		const timer = setTimeout(async () => {
			await this.refresh();
			// A restart or shutdown may have replaced this timer during the read.
			if (this.timer !== timer || this.closed) return;
			const backOff = this.consecutiveFailures >= FAIL_NOTIFY_EVERY;
			this.scheduleRefresh(backOff ? BACKOFF_MS : REFRESH_MS);
		}, delay);
		timer.unref(); // Polling alone must not keep pi open.
		this.timer = timer;
	}

	// 3. Refresh the footer and check for stalled tasks

	badFiles = new Map<string, BadFile>();

	// A running scan may predate a tool write. Requests arriving during it
	// share one subsequent scan and wait for its footer update.
	async refresh() {
		if (this.refreshing) await this.refreshing;
		// A command context can list files before binding. Only session_start
		// enables the footer, automatic claims and reminders to the model.
		if (!this.context || this.closed) return;
		this.refreshing ??= this.refreshOnce(this.context).finally(() => { this.refreshing = undefined; });
		return this.refreshing;
	}

	async refreshOnce(ctx: ExtensionContext) {
		try {
			(globalThis as any).__taskStatusTestHook?.("refresh");
			const { tasks, truncated, dirError } = await readStatusDir(this.badFiles);

			if (this.closed) return;
			ctx = this.context ?? ctx; // The UI can be rebound while reading.
			this.reportDirectoryError(ctx, dirError);
			this.reportOwnerlessTasks(ctx, tasks);
			this.reportFileProblems(ctx, truncated);

			// Hide old tasks only in the footer. They can still need a reminder.
			const sessionTasks = tasks.filter(task => this.canWatch(task));
			this.renderFooter(ctx, sessionTasks.filter(isVisible));
			await this.remindStalledTasks(ctx, sessionTasks);
			this.consecutiveFailures = 0;
		} catch (error) {
			if (this.closed) return;
			this.consecutiveFailures++;
			if (this.consecutiveFailures % FAIL_NOTIFY_EVERY === 0) {
				notify(ctx,
					`[task-status] refresh failed ${this.consecutiveFailures}× ` +
					`(${String(error).slice(0, 120)}) — backing off to ${BACKOFF_MS / 1000}s`,
					"error",
				);
			}
		}
	}

	// Without a session ID, pi cannot filter by owner.
	isolationEnabled() {
		return !!this.sessionId && process.env.PI_TASK_ISOLATION !== "0";
	}

	canWatch(task: Task) {
		if (!this.isolationEnabled()) return true;
		if (!task.owner) return process.env.PI_TASK_SHOW_OWNERLESS === "1";
		return task.owner === this.sessionId;
	}

	// 4. Show the most recently updated tasks in the footer

	lastFooter?: string;

	renderFooter(ctx: ExtensionContext, visibleTasks: Task[]) {
		const theme = ctx.ui.theme;
		const parts: string[] = [];
		for (const task of visibleTasks.slice(0, MAX_TASKS)) {
			const complete = isDone(task);
			const marker = complete ? theme.fg("success", "✓") : theme.fg("accent", "◆");
			const label = theme.fg(complete ? "dim" : "text", task.label ?? task.id ?? "task");
			const progress = ` ${task.done}/${task.total} ${percentComplete(task)}%`;
			const counts = theme.fg(complete ? "success" : "dim", progress);
			const note = task.note ? theme.fg("dim", ` · ${task.note}`) : "";
			const warning = isStale(task) ? theme.fg("warning", " · stale") : "";
			parts.push(marker + " " + label + counts + note + warning);
		}

		const line = parts.length ? parts.join(theme.fg("dim", "   ")) : "";
		if (line === this.lastFooter) return;
		try {
			ctx.ui.setStatus(STATUS_KEY, line || undefined); // An empty footer clears the status.
			this.lastFooter = line;
		} catch {
			// The UI can close during a refresh. Retry on the next poll.
		}
	}

	// 5. Remind the model about stalled tasks, including hidden ones

	remindedAt = new Map<string, number>(); // Task ID -> last updated value we reported.
	reportedDeliveryFailures = new Set<string>();
	reportedClaimFailures = new Set<string>();

	async remindStalledTasks(ctx: ExtensionContext, tasks: Task[]) {
		if (!WAKE_ENABLED || typeof this.pi.sendUserMessage !== "function") return;

		// A deleted task's ID can be reused.
		const taskIds = new Set(tasks.map(task => task.id));
		for (const id of this.remindedAt.keys()) {
			if (!taskIds.has(id)) this.remindedAt.delete(id);
		}

		let sent = 0;
		for (const task of tasks) {
			if (sent >= MAX_NUDGES_PER_TICK) break;
			const id = task.id;
			if (!id || !task.updated || isDone(task)) continue;
			if (task.kind === "bg") continue; // autobg handles its own reminders.
			if (this.remindedAt.get(id) === task.updated) continue;
			const idleSeconds = nowSec() - task.updated;
			if (idleSeconds < WAKE_AFTER_S) continue;

			// Ownerless tasks reach this point only if the user opted in or isolation is off.
			const needsClaim = this.isolationEnabled() && !task.owner;
			const current = needsClaim ? await this.claimBeforeReminder(ctx, task) : task;
			if (this.closed) return;
			if (!current) continue;

			try {
				this.pi.sendUserMessage(stallMessage(current, idleSeconds), { deliverAs: "followUp" });
				this.remindedAt.set(id, task.updated);
				sent++;
			} catch (error) {
				if (this.reportedDeliveryFailures.has(id)) continue;
				this.reportedDeliveryFailures.add(id);
				notify(ctx,
					`[task-status] watchdog nudge for "${id}" failed: ${String(error).slice(0, 120)}`,
					"error",
				);
			}
		}
	}

	// The directory scan may be out of date by the time we get the lock.
	async claimBeforeReminder(ctx: ExtensionContext, snapshot: Task) {
		const id = snapshot.id;
		if (!ID_RE.test(id)) return;
		try {
			const claimed = await withTaskLock(id, async () => {
				const task = await readTask(id);
				if (this.closed) return;
				if (!task || task.owner || task.updated !== snapshot.updated) return;
				if (isDone(task) || task.kind === "bg" || !this.sessionId) return;
				task.owner = this.sessionId;
				await writeStatusAtomic(task, this.checkOpen);
				return task;
			});
			this.reportedClaimFailures.delete(id);
			return claimed;
		} catch (error) {
			// Never send an unconfirmed reminder. Retry on the next poll.
			if (this.closed || this.reportedClaimFailures.has(id)) return;
			this.reportedClaimFailures.add(id);
			notify(ctx, `[task-status] cannot claim "${id}" for reminder: ${String(error).slice(0, 160)}`, "error");
		}
	}

	// Warn the user separately about unreadable files and tasks without owners.
	directoryErrorReported = false;
	fileLimitReported = false;
	reportedFiles = new Set<string>();
	reportedOwnerless = new Set<string>();

	reportDirectoryError(ctx: ExtensionContext, error?: string) {
		if (error && !this.directoryErrorReported) {
			notify(ctx,
				`[task-status] cannot read ${STATUS_DIR} (${error}) ` +
				"— progress chips inactive; see /task-status",
				"error",
			);
		}
		this.directoryErrorReported = !!error;
	}

	reportFileProblems(ctx: ExtensionContext, truncated: number) {
		let reported = 0;
		for (const [file, problem] of this.badFiles) {
			if (reported >= MAX_ANNOUNCE_PER_TICK) break;
			if (problem.count < BAD_AFTER_TICKS || this.reportedFiles.has(file)) continue;
			this.reportedFiles.add(file);
			reported++;
			notify(ctx,
				`[task-status] ignoring ${file}: ${problem.why} ` +
				`(×${problem.count} ticks) — see /task-status`,
				"error",
			);
		}
		if (truncated && !this.fileLimitReported) {
			this.fileLimitReported = true;
			notify(ctx,
				`[task-status] ${truncated} status file(s) beyond PI_TASK_MAX_FILES=${MAX_FILES} ` +
				"are not being read",
				"error",
			);
		}
	}

	reportOwnerlessTasks(ctx: ExtensionContext, tasks: Task[]) {
		if (!this.isolationEnabled() || process.env.PI_TASK_SHOW_OWNERLESS === "1") return;
		let reported = 0;
		const present = new Set<string>();
		for (const task of tasks) {
			const id = task.id;
			if (!id) continue;
			present.add(id);
			if (task.owner || this.reportedOwnerless.has(id)) continue;
			if (reported >= MAX_ANNOUNCE_PER_TICK) continue;
			if (isDone(task) || task.total <= 0 || !isVisible(task)) continue;

			this.reportedOwnerless.add(id);
			reported++;
			const counts = ` ${task.done}/${task.total}`;
			const note = task.note ? ` · ${task.note}` : "";
			notify(
				ctx,
				`[task-status] un-attributed task "${task.label ?? id}"${counts}${note} ` +
					"— not shown or watched in this session. " +
					`If it belongs here: /task-status claim ${id} · ` +
					"otherwise it's another conversation's (legacy writer). " +
					"Full list: /task-status",
				"warning",
			);
		}
		for (const id of this.reportedOwnerless) {
			if (!present.has(id)) this.reportedOwnerless.delete(id);
		}
	}

	// 6. Handle /task-status

	async handleCommand(args: string, ctx: ExtensionContext) {
		if (this.closed) return;
		const input = (args ?? "").trim();
		const [action, id] = input.split(/\s+/);
		if (input === "clear") {
			await this.clearTasks(ctx);
			return;
		}
		if ((action === "claim" || action === "release") && id) {
			if (!ID_RE.test(id)) return ctx.ui.notify(`invalid id "${id}"`, "error");
			if (!this.sessionId) {
				return ctx.ui.notify("claim needs a session id (isolation unavailable)", "error");
			}
			try {
				const message = await withTaskLock(id, () => this.changeOwner(action, id, "command"));
				await this.refresh();
				if (!this.closed) ctx.ui.notify(message, "info");
			} catch (error) {
				if (!this.closed) ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
			}
			return;
		}
		await this.showTaskList(ctx);
	}

	async clearTasks(ctx: ExtensionContext) {
		let removed = 0;
		try {
			for (const name of await fs.readdir(STATUS_DIR)) {
				if (this.closed) return;
				if (!name.endsWith(".json")) continue;
				try {
					const id = path.basename(name, ".json");
					await this.removeStatus(id, false);
					removed++;
				} catch {
					// Continue clearing other files. Report only successful removals.
				}
			}
		} catch (error) {
			// A command can run before polling starts. Report its own failure.
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOENT") {
				if (this.closed) return;
				const reason = code ?? String(error).slice(0, 120);
				notify(ctx, `[task-status] cannot read ${STATUS_DIR} (${reason}), no tasks cleared`, "error");
				return;
			}
		}
		if (this.closed) return;
		this.badFiles.clear();
		this.reportedFiles.clear();
		this.reportedOwnerless.clear();
		this.fileLimitReported = false;
		await this.refresh();
		if (!this.closed) ctx.ui.notify(`Removed ${removed} task status file(s)`, "info");
	}

	async showTaskList(ctx: ExtensionContext) {
		// A refresh may claim a task. Read the current owners for the full listing.
		await this.refresh();
		if (this.closed) return;
		const { tasks, truncated, dirError } = await readStatusDir(this.badFiles);
		if (this.closed) return;
		const sessionId = this.sessionId ?? this.unbound?.id;
		const rows: string[] = [];
		if (!tasks.length && !this.badFiles.size) {
			rows.push(`No task statuses (dir: ${STATUS_DIR})`);
		}
		for (const task of tasks) {
			const marker = isDone(task) ? "✓" : "◆";
			const counts = `${task.done}/${task.total}${task.unit ?? ""}`;
			let row = `${marker} ${task.label ?? task.id}  ${counts} ${percentComplete(task)}%`;
			if (isStale(task)) row += " [stale]";
			if (!isVisible(task)) row += " [hidden]";
			if (sessionId && task.owner && task.owner !== sessionId) row += " [other]";
			if (sessionId && !task.owner) row += " [ownerless]";
			if (task.note) row += "  " + task.note;
			rows.push(row);
		}
		if (this.sessionId && tasks.some(task => !task.owner)) {
			rows.push("  ℹ ownerless rows: /task-status claim <id> to adopt into this conversation");
		}
		if (this.badFiles.size) {
			rows.push("", "Problem files:");
			for (const [file, problem] of this.badFiles) {
				rows.push(`  ✗ ${file} — ${problem.why} (×${problem.count})`);
			}
		}
		if (dirError) rows.push(`  ✗ status dir unreadable: ${dirError}`);
		if (truncated) {
			rows.push(`  ⚠ ${truncated} file(s) beyond PI_TASK_MAX_FILES=${MAX_FILES} unread`);
		}
		if (envIssues.length) rows.push(`  ⚠ env ignored: ${envIssues.join("; ")}`);
		ctx.ui.notify(rows.join("\n"), "info");
	}

	// 7. Handle task_progress

	cliPath = resolveCli();

	async handleTool(params: ProgressInput) {
		const id = String(params.id ?? "").trim();
		if (!ID_RE.test(id)) {
			return toolError(`invalid id "${id}" — use filename-safe [A-Za-z0-9][A-Za-z0-9._-]{0,63}`);
		}

		try {
			this.checkOpen();
			let text: string;
			const action = params.action;
			switch (action) {
				case "claim":
				case "release":
					text = await withTaskLock(id, () => this.changeOwner(action, id, "tool"));
					break;
				case "remove":
					await this.removeStatus(id, true);
					text = `removed status for "${id}"`;
					break;
				case "set":
				case "bump":
				case "done":
					text = await withTaskLock(id, () => this.updateProgress(id, params));
					break;
				default:
					return toolError(`unknown action "${params.action}"`);
			}
			// Refresh only after unlocking. It can claim another stalled task.
			await this.refresh();
			return { content: [{ type: "text" as const, text }], details: {} };
		} catch (error) {
			if (params.action === "remove") {
				const reason = String(error).slice(0, 160);
				return toolError(`cannot remove status file ${statusPath(id)}: ${reason}`);
			}
			return toolError(error instanceof Error ? error.message : String(error));
		}
	}

	// A session can close while we are waiting for the task lock.
	removeStatus(id: string, force: boolean) {
		return withTaskLock(id, () => {
			this.checkOpen();
			return fs.rm(statusPath(id), { force });
		});
	}

	// Both the command and the tool use these ownership rules.
	async changeOwner(action: "claim" | "release", id: string, source: "command" | "tool") {
		const task = await readTask(id);
		this.checkOpen();
		if (action === "claim" && !this.sessionId) {
			throw new Error("claim needs a session id (isolation unavailable in this session)");
		}
		if (!task) {
			if (source === "command") throw new Error(`no readable task "${id}" — see /task-status`);
			if (action === "release") throw new Error(`no such task "${id}"`);
			throw new Error(`no readable task "${id}" — create it with action=set first`);
		}
		if (action === "release") {
			delete task.owner;
			await writeStatusAtomic(task, this.checkOpen);
			return `released "${id}" — ownerless again (hidden here unless PI_TASK_SHOW_OWNERLESS=1)`;
		}

		if (task.owner && task.owner !== this.sessionId) {
			const hint = source === "command"
				? "claim only works on [ownerless] rows"
				: "claim only un-attributed tasks (or your own)";
			throw new Error(`"${id}" belongs to another conversation — ${hint}`);
		}
		task.owner = this.sessionId;
		await writeStatusAtomic(task, this.checkOpen);
		return source === "command"
			? `claimed "${id}" — its chip now belongs to this conversation`
			: `claimed "${id}" — its chip and watchdog now belong to this conversation`;
	}

	async updateProgress(id: string, params: ProgressInput) {
		const previous = await readTask(id);
		this.checkOpen();
		const total = params.total;
		const label = params.label ?? previous?.label ?? id;
		let task: Task;
		let text: string;

		if (params.action === "set") {
			if (!total || total < 1) throw new Error('action "set" requires total >= 1');
			const done = Math.max(0, Math.min(params.done ?? previous?.done ?? 0, total));
			task = { id, label, done, total, updated: nowSec() };
			if (params.note) task.note = params.note;
			if (this.isolationEnabled()) task.owner = this.sessionId;
			await writeStatusAtomic(task, this.checkOpen);
			return setInstructions(task, this.cliPath);
		}

		// A bump or completion can create a missing task if the total is known.
		if (previous) {
			task = previous;
		} else {
			if (!total || total < 1) {
				const hint = params.action === "bump" ? " (or pass total to create it here)" : "";
				throw new Error(`unknown task "${id}" — call action "set" first${hint}`);
			}
			task = { id, label, done: 0, total };
			if (this.isolationEnabled()) task.owner = this.sessionId;
		}

		if (params.label) task.label = params.label;
		if (params.action === "bump") {
			if (total && total >= 1) task.total = total;
			const step = params.n && params.n >= 1 ? params.n : 1;
			// Scripts can report progress before they know the total.
			if (task.total <= 0) task.done += step;
			else if (!isDone(task)) task.done = Math.min(task.done + step, task.total);
			const progress = `${task.label ?? id}: ${task.done}/${task.total}`;
			text = isDone(task)
				? `✓ ${progress} — complete (call action=done or remove to close out)`
				: `◆ ${progress} ${percentComplete(task)}%`;
		} else {
			if (task.total <= 0) {
				task.total = total && total > 0 ? total : task.done;
				if (task.total <= 0) throw new Error("done needs a positive count or total");
			}
			task.done = Math.max(task.done, task.total);
			text = `✓ ${task.label ?? id}: ${task.done}/${task.total} — complete ` +
				`(chip auto-hides after ${Math.round(HIDE_AFTER_S / 60)} min)`;
		}
		if (params.note) task.note = params.note;
		task.updated = nowSec();
		await writeStatusAtomic(task, this.checkOpen);

		// Updating a task from an older writer does not claim it.
		if (previous && !this.canWatch(previous) && !previous.owner) {
			text +=
				`\nNOTE: "${id}" is un-attributed in this session ` +
				"— its chip/watchdog are inactive here. " +
				"If THIS conversation created or dispatches it (e.g. pre-upgrade), " +
				`adopt: task_progress {"action":"claim","id":"${id}"}.`;
		}
		return text;
	}
}

// 8. Read status files

type BadFile = { why: string; count: number };

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// Commands and tools need numeric counts before they can update a task.
async function readTask(id: string): Promise<Task | undefined> {
	try {
		const task = JSON.parse(await fs.readFile(statusPath(id), "utf-8"));
		if (typeof task.done !== "number" || typeof task.total !== "number") return undefined;
		// Always write back to the file we locked.
		task.id = id;
		return task;
	} catch {
		// Missing or incomplete data counts as an absent task for these operations.
		return undefined;
	}
}

// A writer may still be writing the file. Count failures until it reads correctly.
function recordProblem(problems: Map<string, BadFile>, file: string, why: string) {
	const count = problems.get(file)?.count ?? 0;
	problems.set(file, { why, count: count + 1 });
}

async function readStatusDir(problems: Map<string, BadFile>) {
	const tasks: Task[] = [];
	let names: string[];
	try {
		names = await fs.readdir(STATUS_DIR);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") {
			problems.clear();
			return { tasks, truncated: 0 };
		}
		const dirError = `${code || "ERR"}: ${String(error).slice(0, 80)}`;
		return { tasks, truncated: 0, dirError };
	}

	const files = names.filter(name => name.endsWith(".json"));
	const present = new Set(files);
	for (const file of problems.keys()) {
		if (!present.has(file)) problems.delete(file);
	}

	for (const file of files.slice(0, MAX_FILES)) {
		const filePath = path.join(STATUS_DIR, file);
		try {
			const { size } = await fs.stat(filePath);
			if (size > MAX_FILE_BYTES) {
				recordProblem(problems, file, `oversized ${size} B > ${MAX_FILE_BYTES} B`);
				continue;
			}
			const task = JSON.parse(await fs.readFile(filePath, "utf-8")) as Task;
			if (typeof task.done !== "number" || typeof task.total !== "number") {
				recordProblem(problems, file, "JSON lacks numeric done/total");
				continue;
			}
			problems.delete(file);
			if (!task.id) task.id = path.basename(file, ".json");
			tasks.push(task);
		} catch {
			recordProblem(problems, file, "unreadable / invalid JSON");
		}
	}
	tasks.sort((first, second) => (second.updated ?? 0) - (first.updated ?? 0));
	return { tasks, truncated: Math.max(0, files.length - MAX_FILES) };
}

// 9. Display progress and describe the task to pi

function nowSec(): number {
	return Math.floor(Date.now() / 1000);
}

// Treat an unknown or nonpositive total as zero progress.
function percentComplete(task: Task): number {
	const { total } = task;
	if (total <= 0) return 0;
	const done = Math.min(task.done, total);
	return Math.round((done / total) * 100);
}

function isDone(task: Task): boolean {
	return task.total > 0 && task.done >= task.total;
}

function isStale(task: Task): boolean {
	if (!task.updated || isDone(task)) return false;
	return nowSec() - task.updated > STALE_AFTER_S;
}

function isVisible(task: Task): boolean {
	return !task.updated || nowSec() - task.updated <= HIDE_AFTER_S;
}

function notify(ctx: ExtensionContext, message: string, level: "warning" | "error") {
	try {
		ctx.ui.notify(message, level);
	} catch {
		// Keep polling if the UI has already closed.
	}
}

// A queued reminder can arrive late. Include the local time and UTC offset.
function stampNow(): string {
	const date = new Date();
	const pad = (x: number) => String(x).padStart(2, "0");
	const offset = -date.getTimezoneOffset(); // minutes east of UTC (ISO sign)
	const sign = offset >= 0 ? "+" : "-";
	const absolute = Math.abs(offset);
	return (
		`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
		`T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
		`${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`
	);
}

function stallMessage(task: Task, idleSeconds: number) {
	const { id, done, total } = task;
	const label = task.label ?? id;
	const counts = total > 0 ? ` ${done}/${total}` : "";
	const note = task.note ? ` · ${task.note}` : "";
	const minutes = Math.max(1, Math.round(idleSeconds / 60));
	return `⚠️ [task-status] "${label}"${counts}${note} ` +
		`has shown no progress for ${minutes} min (as of ${stampNow()}). ` +
		"NOTE: this notice was queued while the agent was busy " +
		"and may be STALE — first re-check the current state " +
		`(read ${statusPath(id)} or run /task-status) ` +
		"before acting; if the task has since progressed or completed, " +
		"ignore it and move on. " +
		"If genuinely stalled: check the process " +
		`(${process.platform === "win32" ? "tasklist" : "ps aux | grep …"}) ` +
		"and its logs for the stall cause, " +
		"then resume reporting with task_progress. " +
		"If it finished silently or was abandoned: " +
		`close it out with task_progress {"action":"done"|"remove","id":"${id}"}.`;
}

function toolError(msg: string) {
	return { content: [{ type: "text" as const, text: `ERROR: ${msg}` }], details: {}, isError: true };
}

const PYTHON = process.platform === "win32" ? "python" : "python3";

// Quote one argument for the bash tool's shell (Git Bash on Windows).
function shellArg(value: string) {
	const text = process.platform === "win32" ? value.replaceAll("\\", "/") : value;
	return `"${text.replace(/["\\$`]/g, (ch) => `\\${ch}`)}"`;
}

// Give the model the exact file path and session ID to pass to a progress writer.
function setInstructions(task: Task, cliPath: string) {
	const { id, label, done, total, owner } = task;
	const filePath = statusPath(id);
	const quotedFile = shellArg(filePath);
	const quotedTemp = shellArg(`${filePath}.tmp`);
	const ownerField = owner ? `,"owner":"${owner}"` : "";
	const jqGuard = process.platform === "win32" ? "command -v jq >/dev/null && " : "";
	const jqIntro = process.platform === "win32"
		? "Use jq instead only when it is installed and no other writer can update this task."
		: "Use jq instead only when no other writer can update this task.";
	return [
		`✓ Progress chip live in footer: ◆ ${label} ${done}/${total} ${percentComplete(task)}%`,
		"",
		"Run this command inside the script once per completed unit.",
		`    ${PYTHON} ${shellArg(cliPath)} bump --id ${id}${owner ? ` --owner ${owner}` : ""}`,
		"The CLI shares a task lock with pi. Direct JSON writes bypass it.",
		jqIntro,
		`  ${jqGuard}jq --argjson d N --argjson u $(date +%s) '.done=$d|.updated=$u' ` +
			`${quotedFile} > ${quotedTemp} && mv ${quotedTemp} ${quotedFile}`,
		"  (rewriting the full object by hand is only OK with EVERY field kept — owner included:",
		`   {"id":"${id}","label":"${label}","done":N,"total":${total}${ownerField},` +
			`"updated":...}; a partial overwrite`,
		"   silently strips owner and the task goes invisible to this conversation's watchdog)",
		`When finished: task_progress {"action":"done","id":"${id}"} ` +
			`(✓ green; auto-hides 30 min after last update; >${STALE_AFTER_S}s idle shows "· stale").`,
		`Watchdog: if this task shows no update for ${Math.round(WAKE_AFTER_S / 60)} min, ` +
			"the extension wakes the agent (queued, never interrupts) to investigate " +
			"— script-side bumps keep it quiet.",
	].join("\n");
}

// pi uses this description and the parameter schema when the model calls the tool.
const progressTool = {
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
	promptSnippet: "task_progress — live footer progress bar for long-running batch tasks " +
		"(set/bump/done/remove)",
	promptGuidelines: [
		"Before launching any long-running batch job " +
			"(transcription, media conversion, batch downloads, " +
			"multi-item processing loops), " +
			"call task_progress with action=set so the user gets a live footer progress bar; " +
			"wire per-unit updates into the script itself " +
			"(prefer task_status.py bump as shown in the set result). " +
			"Call action=done when the job finishes.",
		"Un-attributed tasks (no owner) are invisible in this session. " +
			"If a task result notes a task is un-attributed " +
			"and THIS conversation created or dispatches it " +
			"(e.g. before an upgrade), adopt it with task_progress action=claim; " +
			"never claim another conversation's task.",
	],
	parameters: Type.Object({
		action: Type.Union(
			[
				Type.Literal("set"), Type.Literal("bump"), Type.Literal("done"),
				Type.Literal("remove"), Type.Literal("claim"), Type.Literal("release"),
			],
			{
				description:
					"set = create/replace task; bump = done += n; done = mark complete; " +
					"remove = delete status file; claim = adopt an un-attributed task into " +
					"this conversation (only ones this conversation created/dispatched, " +
					"e.g. pre-upgrade tasks — never another conversation's); release = strip owner",
			},
		),
		id: Type.String({
			description: "unique task id, filename-safe [A-Za-z0-9._-] " +
				"(e.g. asr-batch); becomes the status filename",
		}),
		label: Type.Optional(Type.String({
			description: "footer display name (≤12 chars advised; default = id or previous label)",
		})),
		total: Type.Optional(Type.Number({
			description: "total units (required for set; also creates/updates on bump/done)",
			minimum: 1,
		})),
		done: Type.Optional(Type.Number({
			description: "set: initial completed count (default 0)",
			minimum: 0,
		})),
		n: Type.Optional(Type.Number({
			description: "bump: increment per call (default 1)",
			minimum: 1,
		})),
		note: Type.Optional(Type.String({
			description: "short suffix after counts, e.g. \"RTF 0.06 · 3.4h left\" (≤24 chars advised)",
		})),
	}),
};

type ProgressInput = Static<typeof progressTool.parameters>;

// 10. Configuration

// Numeric settings below the minimum use the default. Larger values stop at the maximum.
const envIssues: string[] = [];

function envNum(name: string, fallback: number, min: number, max: number): number {
	const raw = process.env[name];
	if (raw === undefined) return fallback;
	if (raw.trim() === "") {
		envIssues.push(`${name}="" → ${fallback}`);
		return fallback;
	}
	const value = Number(raw);
	if (!Number.isFinite(value)) {
		envIssues.push(`${name}="${raw}" not a number → ${fallback}`);
		return fallback;
	}
	if (value < min) {
		envIssues.push(`${name}=${raw} below min ${min} → ${fallback}`);
		return fallback;
	}
	if (value > max) {
		envIssues.push(`${name}=${raw} above max ${max} → clamped to ${max}`);
		return max;
	}
	return value;
}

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

// Check common CLI locations once when pi loads the extension.
function resolveCli(): string {
	const agentDir = path.join(os.homedir(), ".pi", "agent");
	const modules = path.join(agentDir, "npm", "node_modules");
	const candidates = [
		path.join(path.dirname(fileURLToPath(import.meta.url)), "scripts", "task_status.py"),
		path.join(agentDir, "scripts", "task_status.py"),
		path.join(modules, "pi-taskwatcher", "scripts", "task_status.py"),
		path.join(modules, "pi-task-status", "scripts", "task_status.py"), // pre-rename installs
	];
	for (const candidate of candidates) {
		try {
			accessSync(candidate);
			return candidate;
		} catch {
			/* try next */
		}
	}
	return candidates[0]; // Fallback path for the example in the tool result.
}
