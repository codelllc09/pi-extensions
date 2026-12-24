// By default, autobg moves long bash commands to the background and reports when they finish.
// It watches for tools that stop reporting progress and can abort the run.
// It also lists MCP servers that have no explicit timeout.

/// <reference lib="es2024.promise" />

import {
	AgentSession, createBashTool, ExtensionRunner, getShellConfig, SHELL_COMMAND_ENV_VAR,
	type ExtensionAPI, type ExtensionContext, type SessionShutdownEvent, type ShellConfig,
} from "@earendil-works/pi-coding-agent";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import {
	STATUS_DIR, statusPath, type Task, TaskLockBusyError, withLogLock, withTaskLock, writeStatusAtomic,
} from "./task-files.ts";

// 1. Connect the plugin to pi

export default function autobg(pi: ExtensionAPI) {
	const state = new AutoBgState(pi);
	let sessionKey: object | undefined;
	let stopObserving: (() => void) | undefined;
	let handoffTimer: NodeJS.Timeout | undefined;

	// In defer mode, pi or another extension runs bash. We still watch for silence.
	if (!BASH_TAKEOVER_OFF) registerBash(state, prepareBash);
	registerWatchdog(state);

	async function list(_args: string, ctx: ExtensionContext) {
		ctx.ui.notify(listBackgroundTasks(state), "info");
	}
	pi.registerCommand("autobg", { description: "List backgrounded bash tasks (autobg)", handler: list });
	sdkBindings.set(list, prepareBash);

	pi.on("session_start", (event, ctx) => {
		open(ctx, event.reason === "reload" ? "reload" : "startup", agentSession(pi));
	});
	pi.on("session_shutdown", shutdown);
	pi.on("mcp_servers_change", (_event, ctx) => {
		state.uiContext = ctx;
		adviseMcp(state);
	});
	pi.on("turn_end", (_event, ctx) => {
		if (state.pending.length && ctx?.hasPendingMessages?.()) flushWakes(state);
	});

	// The SDK and earlier startup handlers can both run bash before session_start.
	function prepareBash(host?: AgentSession) {
		if (sessionKey || state.bashSession.current !== state) return;
		host ??= agentSession(pi);
		if (host) open(host.extensionRunner.createContext(), "sdk", host);
	}

	function open(ctx: ExtensionContext, reason: "startup" | "reload" | "sdk", host?: AgentSession) {
		// An earlier startup callback may finish after shutdown or handoff.
		const previous = state.bashSession;
		if (sessionKey && !previous.closed && previous.current !== state) return;
		const target = liveSession(ctx, host);
		if (!target || (reason !== "startup" && !target.manager)) return;
		const { key, manager, runner, host: observedHost } = target;
		const pending = key && reloading.get(key);
		// bindExtensions can emit another startup while the same host is reloading.
		if (pending && (pending.loading || reason !== "startup")) {
			state.bashSession = pending;
			if (pending.closed) return;
			if (pending.loading) {
				// Early commands can join now. Only the final runner may send notices.
				pending.loading.resume = () => {
					if (liveSession(ctx, host)) activate();
				};
				return;
			}
		} else if (pending?.closed) {
			reloading.delete(key);
		}
		activate();

		function activate() {
			stopObserving?.();
			sessionKey = key;
			state.uiContext = ctx;
			let id: string | undefined;
			try {
				id = manager?.getSessionId();
			} catch {
				// Bash can still supply PI_SESSION_ID.
			}
			const session = state.bashSession;
			if (session.reloadTimer && key) {
				endHandoff(key, session, "resume");
				session.current = state;
			}
			if (session.closed || session.id !== id) {
				session.close();
				state.bashSession = new BashSession(state, id);
			}
			// Replay in order through the new instance's batch window.
			for (const notice of state.bashSession.held) deliver(state, notice);
			state.bashSession.held.length = 0;
			stopObserving = observeSession(observedHost, runner, state.bashSession, shutdown);
			if (reason === "sdk") return;

			clearTimeout(state.cleanupTimer);
			state.bashSession.statusFailAnnounced = false;
			if (CLEANUP_ENABLED) scheduleSweep(state, 30_000);
			adviseMcp(state);
			reportConfiguration(state);
		}
	}

	function shutdown(event: SessionShutdownEvent, ctx?: ExtensionContext) {
		stopWatching(state);
		state.promptBalance = 0;
		clearTimeout(state.cleanupTimer);
		state.cleanupTimer = undefined;
		const session = state.bashSession;
		const notices = state.takeWakes();
		if (event?.reason === "reload") {
			if (sessionKey && stopObserving && session.current === state) {
				handoffTimer = beginHandoff(sessionKey, session, notices, stopObserving);
			}
			return;
		}

		// Only the outgoing instance or its unstarted replacement can cancel this handoff.
		const key = sessionKey ?? (ctx && liveSession(ctx, agentSession(pi))?.key);
		const pending = key && reloading.get(key);
		const canCancel = sessionKey ? pending?.reloadTimer === handoffTimer : session.current === state;
		if (key && pending?.reloadTimer && canCancel) endHandoff(key, pending, "shutdown");
		if (session.current !== state) return;
		stopObserving?.();
		stopObserving = undefined;
		session.close();
	}
}

// An overlapping reload can supersede a runner without invalidating its context.
function liveSession(ctx: ExtensionContext, host?: AgentSession) {
	try {
		const manager = ctx?.sessionManager;
		const runner = captureReceiver(ExtensionRunner?.prototype, "hasUI", () => ctx.hasUI);
		if (host && runner && host.extensionRunner !== runner) return;
		return {
			key: host ?? manager, manager,
			host: host?.sessionManager === manager ? host : undefined,
			runner: runner?.createContext().sessionManager === manager ? runner : undefined,
		};
	} catch {
		return; // pi invalidated this context during a replacement.
	}
}

// pi awaits shutdown handlers in order. Intercept dispatch on this runner
// so a slow earlier handler cannot let a pending batch start a new turn.
function observeSession(
	host: AgentSession | undefined, initial: ExtensionRunner | undefined,
	session: BashSession, shutdown: (event: SessionShutdownEvent) => void,
) {
	let active = true;
	let runner: ExtensionRunner | undefined;
	let restoreEmit: (() => void) | undefined;
	let restoreReload: (() => void) | undefined;
	let restoreDispose: (() => void) | undefined;
	if (initial) watchRunner(initial);
	if (host) {
		const reload = host.reload.bind(host);
		const dispose = host.dispose.bind(host);
		restoreReload = replaceMethod(host, "reload", async options => {
			if (!active) return reload(options);
			const loading = session.loading ??= { count: 0 };
			loading.count++;
			try {
				await reload({
					...options,
					beforeSessionStart() {
						watchRunner(host.extensionRunner);
						return options?.beforeSessionStart?.();
					},
				});
				// An unbound SDK session skips both startup callbacks.
				if (watchRunner(host.extensionRunner)) {
					const command = host.extensionRunner.getRegisteredCommands().find(c => sdkBindings.has(c.handler));
					if (command) sdkBindings.get(command.handler)?.(host);
				}
			} finally {
				// Overlapping reloads can finish in either order, including on failure.
				if (--loading.count === 0 && active) {
					session.loading = undefined;
					loading.resume?.();
				}
			}
		});
		// Direct SDK disposal skips session_shutdown. Install both host hooks together.
		restoreDispose = restoreReload && replaceMethod(host, "dispose", () => {
			try {
				if (active) shutdown({ type: "session_shutdown", reason: "quit" });
			} finally {
				dispose();
			}
		});
	}
	return () => {
		if (!active) return;
		active = false;
		session.loading = undefined;
		restoreEmit?.();
		restoreReload?.();
		restoreDispose?.();
	};

	function watchRunner(next: ExtensionRunner) {
		if (!active || next === runner) return false;
		restoreEmit?.();
		runner = next;
		if (session.loading) session.loading.resume = undefined;
		const emit = next.emit.bind(next);
		restoreEmit = replaceMethod(next, "emit", event => {
			if (active && runner === next && event.type === "session_shutdown") {
				try {
					shutdown(event);
				} catch {
					// pi still runs our registered handler with a fresh context.
				}
			}
			return emit(event);
		});
		return true;
	}
}

function agentSession(pi: ExtensionAPI) {
	if (pi.getActiveTools) return captureReceiver(AgentSession?.prototype, "getActiveToolNames", () => pi.getActiveTools());
}

// pi exposes neither object on the extension API. Its hasUI and getActiveTools
// reads call the corresponding instance methods synchronously. Restore each
// prototype before yielding and observe only the captured instances.
function captureReceiver<T extends object, K extends keyof T>(proto: T, key: K, read: () => unknown) {
	if (!proto || !Object.getOwnPropertyDescriptor(proto, key)?.writable) return;
	const original = proto[key];
	if (typeof original !== "function") return;
	let receiver: T | undefined;
	const capture = function(this: T, ...args: unknown[]) {
		receiver ??= this;
		return Reflect.apply(original, this, args);
	};
	const restore = replaceMethod(proto, key, capture as T[K]);
	if (!restore) return;
	try {
		read();
		return receiver;
	} catch {
		return;
	} finally {
		restore();
	}
}

function replaceMethod<T extends object, K extends keyof T>(target: T, key: K, value: T[K]) {
	const original = Object.getOwnPropertyDescriptor(target, key);
	if (!Reflect.defineProperty(target, key, { value, writable: true, configurable: true })) return;
	return () => {
		// Leave a later extension's wrapper intact.
		if (target[key] !== value) return;
		if (original) Reflect.defineProperty(target, key, original);
		else Reflect.deleteProperty(target, key);
	};
}

// pi can load one module for several live sessions. Never share their tasks or messages.
export class AutoBgState {
	pi: ExtensionAPI;
	bashSession = new BashSession(this);
	uiContext: ExtensionContext | undefined;
	deferAnnounced = false;
	advisedServers = new Set<string>();

	watched = new Map<string, Watch>();
	abortCount = new Map<string, number>();
	stallNotes = new Map<string, number>();
	tickTimer: NodeJS.Timeout | undefined;
	// A delayed prompt start can arrive after its end. Keep the signed count.
	promptBalance = 0;

	wakeFailAnnounced = new Set<string>();
	wakeTimer: NodeJS.Timeout | undefined;
	pending: string[] = [];
	pendingChars = 0;

	cleanupTimer: NodeJS.Timeout | undefined;
	failedSweeps = 0;

	constructor(pi: ExtensionAPI) {
		this.pi = pi;
	}

	// Commands can outlive a reload. Use the receiving instance's batch window.
	queueFollowUp(text: string) {
		const count = this.pending.length;
		const length = batchHeader(count + 1).length + this.pendingChars + 2 * count + text.length;
		if (count && length > WAKE_BATCH_MAX_CHARS) flushWakes(this);
		this.pending.push(text);
		this.pendingChars += text.length;
		// Keep the timer referenced until delivery or session shutdown.
		if (!this.wakeTimer) this.wakeTimer = setTimeout(flushWakes, WAKE_BATCH_MS, this);
	}

	takeWakes() {
		clearTimeout(this.wakeTimer);
		this.wakeTimer = undefined;
		this.pendingChars = 0;
		const notices = this.pending;
		this.pending = [];
		return notices;
	}
}

type NoticeKind = "info" | "warning" | "error";
type Notice = { text: string; kind: NoticeKind | "followUp" };

// A running command keeps its original BashSession across module reloads.
// A new module must be able to take over using the original fields and methods.
class BashSession {
	id?: string;
	current?: AutoBgState;
	tasks = new Map<string, BackgroundTask>();
	statusWriteFails = 0;
	statusFailAnnounced = false;
	loading?: { count: number; resume?: () => void };
	reloadTimer?: NodeJS.Timeout;
	reloadObserver?: WeakRef<() => void>;
	held: Notice[] = [];

	constructor(state: AutoBgState, id?: string) {
		this.current = state;
		this.id = id;
	}

	get closed() {
		return !this.current && !this.reloadTimer;
	}

	notify(text: string, kind: Notice["kind"]) {
		if (this.current) deliver(this.current, { text, kind });
		else if (this.reloadTimer) this.held.push({ text, kind });
	}

	followUp(message: string) {
		this.notify(stamped(message), "followUp");
	}

	close() {
		clearTimeout(this.reloadTimer);
		this.reloadTimer = undefined;
		this.current = undefined;
		this.held.length = 0;
		for (const task of this.tasks.values()) clearTimeout(task.refreshTimer);
		this.tasks.clear();
	}
}

function deliver(state: AutoBgState, { text, kind }: Notice) {
	if (kind === "followUp") state.queueFollowUp(text);
	else safeNotify(state, text, kind);
}

function beginHandoff(key: object, session: BashSession, pending: string[], stopObserving: () => void) {
	for (const text of pending) session.held.push({ text, kind: "followUp" });
	session.current = undefined;
	// Keep observing a second shutdown without keeping the old runner alive.
	session.reloadObserver = new WeakRef(stopObserving);
	reloading.set(key, session);
	const timer = setTimeout(() => {
		if (session.reloadTimer === timer) endHandoff(key, session, "timeout");
	}, RELOAD_WAIT_MS);
	session.reloadTimer = timer;
	timer.unref();
	return timer;
}

function endHandoff(key: object, session: BashSession, reason: "resume" | "shutdown" | "timeout") {
	const loading = session.loading;
	// Direct SDK disposal can leave a reload in flight. Its late startup must see a closed session.
	const cancelled = reason === "shutdown" && loading !== undefined;
	if (!cancelled && reloading.get(key) === session) reloading.delete(key);
	session.reloadObserver?.deref()?.();
	session.reloadObserver = undefined;
	if (reason === "resume") {
		clearTimeout(session.reloadTimer);
		session.reloadTimer = undefined;
		return;
	}
	session.close();
	// Expiry drops old tasks, but the replacement can still accept new commands.
	if (reason === "timeout") loading?.resume?.();
}

// /reload imports a fresh module. AgentSession survives it, while an in-memory
// fork can reuse the manager. Bare extension runners fall back to the manager.
const RELOADING = Symbol.for("pi-taskwatcher.autobg.reloading");
const SDK_BINDINGS = Symbol.for("pi-taskwatcher.autobg.sdkBindings");
const shared = globalThis as unknown as {
	[RELOADING]?: WeakMap<object, BashSession>;
	[SDK_BINDINGS]?: WeakMap<object, (host: AgentSession) => void>;
};
const reloading = (shared[RELOADING] ??= new WeakMap());
// The registered command identifies the exact plugin instance on unbound SDK runners.
const sdkBindings = (shared[SDK_BINDINGS] ??= new WeakMap());

// Keep pi's bash tool and replace only the code that runs the command.
function registerBash(state: AutoBgState, prepare: () => void) {
	const tool = createBashTool(process.cwd(), {
		operations: {
			// pi calls exec for each bash command we handle.
			exec(command, cwd, options) {
				prepare();
				return runBash(state, command, cwd, options);
			},
		},
	});

	// The tool can include prompt guidelines even when its return type omits them.
	const original = tool as { promptGuidelines?: string[] };
	state.pi.registerTool({
		...tool,
		promptGuidelines: [
			...(original.promptGuidelines ?? []),
			`Commands running longer than ${Math.round(DEMOTE_MS / 1000)}s ` +
				"are automatically detached to the background: " +
				"the result you receive says so and the command keeps running " +
				"(NOT killed, NOT failed). Do not re-run it. " +
				"If this session stays open, you will receive the exit code and output tail. " +
				"Meanwhile proceed with other work or read the log file given in the result. " +
				"Large logs stop updating at the limit. The completion notice includes recent output.",
		],
	});
}

// 2. Run a bash command

// pi sends output to the user through onData. Esc triggers signal.
interface BashOptions {
	onData(chunk: Buffer): void;
	signal?: AbortSignal;
	timeout?: number; // seconds
	env?: NodeJS.ProcessEnv;
}

export async function runBash(state: AutoBgState, command: string, cwd: string, options: BashOptions) {
	const session = state.bashSession;
	if (options.signal?.aborted) throw new Error("aborted");
	try {
		await fs.access(cwd);
	} catch {
		throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`);
	}
	if (options.signal?.aborted) throw new Error("aborted");

	// A shorter timeout sends the command to the background sooner.
	let foregroundMs = DEMOTE_MS;
	if (options.timeout !== undefined) {
		foregroundMs = Math.min(foregroundMs, options.timeout * 1000);
	}

	const child = startShell(session, command, cwd, options.env);
	const startedAt = Date.now();
	const outcome = await waitInForeground(child, options, foregroundMs);
	if (outcome === "exited") {
		return { exitCode: shellExitCode(child) };
	}

	// Keep the same shell running. Return now and report its exit code later.
	const owner = options.env?.PI_SESSION_ID ?? session.id;
	const task = trackBackgroundTask(session, child, command, startedAt, owner);
	// Finish creating the status before the caller can remove it by ID.
	await task.pendingUpdate;
	const notice = detachNotice(task, foregroundMs);
	options.onData(Buffer.from(notice));
	return { exitCode: 0 };
}

// pi chooses the shell. Node's spawn starts the process and opens its output pipes.
function startShell(session: BashSession, command: string, cwd: string, env?: NodeJS.ProcessEnv) {
	const shell = getShellConfig();
	const { args, env: shellEnv, fromStdin } = shellInvocation(shell, command, env);
	const child = spawn(shell.shell, args, {
		cwd,
		// On Unix, give the shell its own process group so Esc can stop the group.
		detached: process.platform !== "win32",
		env: shellEnv,
		stdio: [fromStdin ? "pipe" : "ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	if (fromStdin) {
		child.stdin?.on("error", (error) => {
			session.notify(`[autobg] cannot send command to shell: ${error.message}`, "error");
		});
		child.stdin?.end(command);
	}
	return child;
}

// Map pi's shell transport to spawn arguments and environment.
// Windows Git Bash receives the command in PI_BASH_COMMAND instead of argv.
export function shellInvocation(
	shell: Pick<ShellConfig, "args" | "commandTransport">, command: string, env?: NodeJS.ProcessEnv,
) {
	const transport = shell.commandTransport ?? "argv";
	const fromStdin = transport === "stdin";
	const args = transport === "argv" ? [...shell.args, command] : shell.args;
	const baseEnv = env ?? process.env;
	const shellEnv = transport === "env"
		? { ...baseEnv, [SHELL_COMMAND_ENV_VAR]: command }
		: baseEnv;
	return { args, env: shellEnv, fromStdin };
}

// The deadline hands off a running shell. An earlier exit cancels the deadline.
async function waitInForeground(child: ChildProcess, options: BashOptions, foregroundMs: number) {
	const result = Promise.withResolvers<"exited" | "background">();
	let drainTimer: NodeJS.Timeout | undefined;

	const deadline = setTimeout(() => {
		if (options.signal?.aborted || child.exitCode !== null || child.signalCode !== null) return;
		// Keep output in the pipes until the log takes over.
		child.stdout?.pause();
		child.stderr?.pause();
		result.resolve("background");
	}, foregroundMs);

	function onExit() {
		clearTimeout(deadline);
		// Descendants may still write after the shell exits. Wait for a quiet gap.
		drainTimer = setTimeout(() => result.resolve("exited"), EXIT_GRACE_MS);
	}

	function onOutput(chunk: Buffer) {
		options.onData(chunk);
		drainTimer?.refresh(); // Restart the quiet gap after late output.
	}

	function onAbort() {
		if (child.pid) killTree(child.pid);
	}

	child.once("exit", onExit);
	child.once("error", result.reject);
	child.stdout?.on("data", onOutput);
	child.stderr?.on("data", onOutput);
	options.signal?.addEventListener("abort", onAbort);

	try {
		const outcome = await result.promise;
		if (options.signal?.aborted) throw new Error("aborted");
		return outcome;
	} finally {
		// Esc and live output belong to the foreground only.
		clearTimeout(deadline);
		clearTimeout(drainTimer);
		child.off("exit", onExit);
		child.off("error", result.reject);
		child.stdout?.off("data", onOutput);
		child.stderr?.off("data", onOutput);
		options.signal?.removeEventListener("abort", onAbort);
	}
}

function killTree(pid: number) {
	if (process.platform === "win32") {
		// Windows has no process groups; taskkill /T stops the shell and its children.
		const taskkill = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
		const fallback = () => {
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				/* The shell may already be gone. */
			}
		};
		try {
			const child = spawn(taskkill, ["/F", "/T", "/PID", String(pid)], {
				stdio: "ignore",
				detached: true,
				windowsHide: true,
			});
			child.once("error", fallback);
		} catch {
			fallback();
		}
		return;
	}
	try {
		process.kill(-pid, "SIGKILL"); // detached process group
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			/* Both stop attempts failed. The process may already be gone. */
		}
	}
}

// A shell killed by a signal reports 128 plus the signal number.
export function shellExitCode(child: ChildProcess): number {
	if (child.exitCode !== null) return child.exitCode;
	const signal = child.signalCode;
	return signal ? 128 + (os.constants.signals[signal] ?? 0) : 1;
}

// 3. Keep running after the tool returns

interface BackgroundTask {
	id: string;
	session: BashSession;
	child: ChildProcess;
	command: string;
	startedAt: number;
	logPath: string;
	output: OutputTail;
	logFailed?: boolean;
	silentSince: number | undefined; // Cleared after a warning, reset by new output.
	refreshTimer?: NodeJS.Timeout;
	pendingUpdate?: Promise<void>;
	initialStatus?: Task;
}

// Keep filenames distinct even when two sessions have the same ID prefix.
let taskNumber = 0;

function trackBackgroundTask(
	session: BashSession, child: ChildProcess,
	command: string, startedAt: number, owner?: string,
) {
	const prefix = (session.id ?? "x").slice(0, 4);
	const timestamp = Date.now().toString(36).slice(-4);
	const id = `bg-${prefix}${timestamp}-${++taskNumber}`;
	const label = command.trim().split(/\s+/)[0].slice(0, 8) || "cmd";
	const task: BackgroundTask = {
		id, session, child, command, startedAt,
		initialStatus: { id, label: `bg·${label}`, done: 0, total: 1, kind: "bg", owner: owner || undefined },
		logPath: path.join(BG_DIR, `${id}.log`),
		output: new OutputTail(TAIL_BYTES),
		silentSince: Date.now(),
	};
	if (!session.closed) session.tasks.set(id, task);

	child.once("exit", () => {
		// Give the log time to receive the last output.
		setTimeout(finishBackground, BG_EXIT_GRACE_MS, task);
	});
	child.on("error", (error) => {
		session.notify(`[autobg] ${id}: ${error.message}`, "error");
	});
	void redirectOutput(task);

	task.pendingUpdate = writeStatus(task, { note: "running" });
	scheduleUpdate(task);
	return task;
}

function detachNotice(task: BackgroundTask, foregroundMs: number): string {
	return [
		"",
		`[autobg] Command still running after ${formatDuration(foregroundMs)} — ` +
			`detached to background (pid ${task.child.pid}, NOT killed):`,
		`- task id: ${task.id} (footer chip; /autobg, /task-status)`,
		`- log: ${task.logPath} (capped at ${MAX_LOG_BYTES / 1024} KiB)`,
		"- if this session stays open, expect the exit code and output tail when the command finishes",
		"- sanity-check now if you expected this to finish much sooner: " +
			"tail the log once — it may be stuck (waiting on input/network) " +
			"rather than slow; slow-but-alive is fine to leave running",
		"- proceed with other work meanwhile; " +
			"after truncation the log stops updating until the pipes close; do NOT re-run this command",
		"",
	].join("\n");
}

// The shell can exit while descendants still hold the pipes. Drain them
// until close, independently of the session and the shell's exit notice.
async function redirectOutput(task: BackgroundTask) {
	const { child, id, session, logPath } = task;
	const output = new PassThrough();
	child.stdout?.pipe(output, { end: false });
	child.stderr?.pipe(output, { end: false });
	child.once("close", () => output.end());

	try {
		await fs.mkdir(BG_DIR, { recursive: true });
		await withLogLock(logPath, async () => {
			const file = await fs.open(logPath, "wx+");
			try {
				await writeLog(task, file, output);
			} finally {
				await file.close();
			}
		});
	} catch (error) {
		// Continue draining both pipes even when opening or writing the log fails.
		task.logFailed = true;
		output.on("data", chunk => recordOutput(task, chunk));
		output.resume();
		session.notify(`[autobg] cannot create or write log for ${id}: ${String(error).slice(0, 160)}`, "error");
	}
}

async function writeLog(task: BackgroundTask, file: fs.FileHandle, output: PassThrough) {
	let tailStart = 0;
	// Keep the stream usable by the error handler if a write fails.
	for await (const chunk of output.iterator({ destroyOnReturn: false })) {
		const room = MAX_LOG_BYTES - task.output.total;
		recordOutput(task, chunk);
		if (tailStart) continue;
		if (room > 0) await file.writeFile(chunk.subarray(0, room));
		if (chunk.length <= room) continue;

		// A command reading its own log must eventually reach EOF.
		tailStart = await markTruncation(file);
		if (!task.session.closed) {
			const text = `[autobg] ${task.id}: ${TRUNCATION}. Capturing recent output in memory until the pipes close.`;
			task.session.notify(text, "warning");
			task.session.followUp(text);
		}
	}

	if (tailStart) {
		const tail = task.output.bytes().subarray(-LOG_TAIL_BYTES);
		await writeAt(file, skipPartialCharacter(tail), tailStart);
	} else {
		// Start retention at close, even for a long, quiet command.
		const now = new Date();
		await file.utimes(now, now);
	}
}

function recordOutput(task: BackgroundTask, chunk: Buffer) {
	task.silentSince = Date.now();
	task.output.append(chunk);
}

// Keep a bounded tail for the exit notice even when disk writes have stopped.
export class OutputTail {
	total = 0;
	private readonly buffer: Buffer;

	constructor(capacity: number) {
		this.buffer = Buffer.alloc(capacity);
	}

	append(chunk: Buffer) {
		const size = this.buffer.length;
		this.total += chunk.length;
		const data = chunk.subarray(-size);
		const start = (this.total - data.length) % size;
		const copied = data.copy(this.buffer, start);
		if (copied < data.length) data.copy(this.buffer, 0, copied);
	}

	bytes(): Buffer {
		if (this.total <= this.buffer.length) return this.buffer.subarray(0, this.total);
		const start = this.total % this.buffer.length;
		return Buffer.concat([this.buffer.subarray(start), this.buffer.subarray(0, start)]);
	}
}

// Keep the first bytes visible during capture. Only on overflow, reclaim
// space inside the limit for one marker and a final tail.
async function markTruncation(file: fs.FileHandle) {
	let head = MAX_LOG_BYTES - LOG_MARKER.length - LOG_TAIL_BYTES;
	// Back up at most three bytes if the cut splits a UTF-8 character.
	const boundary = Buffer.alloc(4);
	await file.read(boundary, 0, 4, head - 3);
	for (let i = 3; i > 0 && (boundary[i] & 0xc0) === 0x80; i--) head--;
	await writeAt(file, LOG_MARKER, head);
	const start = head + LOG_MARKER.length;
	await file.truncate(start);
	return start;
}

function skipPartialCharacter(bytes: Buffer) {
	let start = 0;
	while (start < 3 && (bytes[start] & 0xc0) === 0x80) start++;
	return bytes.subarray(start);
}

async function writeAt(file: fs.FileHandle, bytes: Buffer, position: number) {
	for (let offset = 0; offset < bytes.length;) {
		const { bytesWritten } = await file.write(bytes, offset, bytes.length - offset, position + offset);
		if (!bytesWritten) throw new Error("short log write");
		offset += bytesWritten;
	}
}

// Wait for each update before scheduling the next one.
function scheduleUpdate(task: BackgroundTask) {
	if (!task.session.tasks.has(task.id)) return;
	task.refreshTimer = setTimeout(async () => {
		await task.pendingUpdate;
		if (!task.session.tasks.has(task.id)) return;
		task.pendingUpdate = updateBackground(task);
		await task.pendingUpdate;
		scheduleUpdate(task);
	}, TOUCH_S * 1000);
	task.refreshTimer.unref(); // A refresh alone must not keep pi open.
}

async function updateBackground(task: BackgroundTask) {
	await writeStatus(task, {
		note: `running ${formatDuration(Date.now() - task.startedAt)}`,
	});
	if (!task.session.tasks.has(task.id) || task.silentSince === undefined) return;
	const silent = Date.now() - task.silentSince;
	if (silent < BG_STUCK_S * 1000) return;
	task.silentSince = undefined;
	reportSilence(task, silent);
}

// Name the platform-specific commands for inspecting and stopping a silent task.
export function silenceHint(
	pid: number | undefined,
	logPath: string,
	platform: NodeJS.Platform = process.platform,
): string {
	if (platform === "win32") {
		// Git Bash otherwise expands /FI, /T and /F as filesystem paths.
		const native = "MSYS2_ARG_CONV_EXCL='*'";
		return `inspect the process (${native} tasklist /FI "PID eq ${pid}"; the log at ${logPath}), ` +
			`and if it is stuck, kill it with ${native} taskkill /PID ${pid} /T /F and proceed differently.`;
	}
	return `inspect the process (ps; the log at ${logPath}), ` +
		`and if it is stuck, kill ${pid} and proceed differently.`;
}

function reportSilence(task: BackgroundTask, silent: number) {
	const duration = formatDuration(Date.now() - task.startedAt);
	const { id, command, logPath, child } = task;
	task.session.notify(
		`⏱ [autobg] ${id} still running after ${duration} ` +
			`with no log output for ${formatDuration(silent)} — check it ` +
			`(/autobg, log ${logPath}).`,
		"warning",
	);
	task.session.followUp(
		`[autobg] Background task ${id} (pid ${child.pid}) ` +
			`has run ${duration} with no log output for ${formatDuration(silent)}. ` +
			`command: ${command.trim().split("\n")[0]?.slice(0, 72)}\n` +
			"If this is expected (quiet long run: sleep, training, transfer), ignore. " +
			`If suspicious: ${silenceHint(child.pid, logPath)}`,
	);
}

// Save the result even if pi has already closed the session.
async function finishBackground(task: BackgroundTask) {
	const { child, command, id, logPath } = task;
	clearTimeout(task.refreshTimer);
	task.session.tasks.delete(id);
	const duration = formatDuration(Date.now() - task.startedAt);
	const exitCode = shellExitCode(child);
	// The final status must be the last write, even if a refresh is still in flight.
	await task.pendingUpdate;
	await writeStatus(task, { done: 1, total: 1, note: `exit ${exitCode} · ${duration}` });
	if (task.session.closed) return;

	const mark = exitCode === 0 ? "✅" : "⚠️";
	const head = command.trim().split("\n")[0]?.slice(0, 72) ?? "";
	const tail = skipPartialCharacter(task.output.bytes()).toString("utf8").trimEnd().slice(-2048);
	const note = logNote(task);
	task.session.followUp(
		`${mark} [${id}] Background command ` +
			`finished: ${exitLabel(child, exitCode)}, total ${duration}\n` +
			`command: ${head}\noutput tail:\n${tail || "(no output)"}\n` +
			`(log ${logPath}${note}; if it served an earlier task, ` +
			"wrap that up with this result)",
	);
}

function logNote(task: BackgroundTask) {
	if (task.logFailed) return " (log unreadable)";
	return task.output.total > MAX_LOG_BYTES ? ` (${TRUNCATION})` : "";
}

function exitLabel(child: ChildProcess, code: number): string {
	if (code === 0) return "exit 0 (success)";
	const sig = child.signalCode;
	if (sig) return `exit ${code} (killed by ${sig})`;
	if (code === 130) return "exit 130 (interrupted)";
	return `exit ${code} (failed)`;
}

export function listBackgroundTasks(state: AutoBgState): string {
	if (state.bashSession.tasks.size === 0) return "No backgrounded commands running.";
	const lines: string[] = [];
	for (const task of state.bashSession.tasks.values()) {
		const duration = formatDuration(Date.now() - task.startedAt);
		lines.push(`${task.id} · pid ${task.child.pid} · ${duration}`);
		lines.push(`  log: ${task.logPath}${logNote(task)}`);
	}
	return lines.join("\n");
}

// 4. Watch other tools for long gaps in progress

interface Watch {
	context: ExtensionContext;
	toolName: string;
	toolCallId: string;
	startedAt: number;
	lastActivityAt: number;
	silenceHandled: boolean; // resets on progress, even if the notice budget was exhausted
	hadStallNotice: boolean; // retained until the call ends
	abortDecided: boolean; // includes the case where the cap prevented an abort
}

// Track top-level tool calls. Each progress update resets the silence timer.
function registerWatchdog(state: AutoBgState) {
	state.pi.on("ui_prompt_start", () => {
		state.promptBalance++;
	});
	state.pi.on("ui_prompt_end", () => {
		state.promptBalance--;
		// Count silence from dismissal, even for prompts entirely between ticks.
		const now = Date.now();
		for (const call of state.watched.values()) call.lastActivityAt = now;
	});

	state.pi.on("tool_execution_start", (event, ctx) => {
		state.uiContext = ctx;
		if (event.parentToolCallId || SKIP_WATCH.has(event.toolName)) return;
		state.watched.set(event.toolCallId, {
			context: ctx,
			toolName: event.toolName,
			toolCallId: event.toolCallId,
			startedAt: Date.now(),
			lastActivityAt: Date.now(),
			silenceHandled: false,
			hadStallNotice: false,
			abortDecided: false,
		});
		scheduleTick(state);
	});
	state.pi.on("tool_execution_update", (event) => {
		const call = state.watched.get(event.toolCallId);
		if (call) {
			call.lastActivityAt = Date.now();
			call.silenceHandled = false; // real progress re-arms the stall notice
		}
	});
	state.pi.on("tool_execution_end", (event) => {
		const call = state.watched.get(event.toolCallId);
		state.watched.delete(event.toolCallId);
		// Follow up on a successful call if it was warned and never reached the abort decision.
		if (call?.hadStallNotice && !call.abortDecided && !event.isError) {
			wake(
				state,
				event.toolCallId,
				`[autobg] Note: tool ${call.toolName} completed ` +
					`after ${formatDuration(Date.now() - call.startedAt)}, ` +
					"despite an earlier stall — for this kind of work " +
					"prefer stepwise or backgroundable calls.",
			);
		}
	});
	state.pi.on("agent_end", () => stopWatching(state));
}

function stopWatching(state: AutoBgState) {
	state.watched.clear();
	clearTimeout(state.tickTimer);
	state.tickTimer = undefined;
}

// Aborting a run would close an open prompt. Wait for the user first.
function scheduleTick(state: AutoBgState) {
	if (state.tickTimer !== undefined || !state.watched.size) return;
	state.tickTimer = setTimeout(() => {
		state.tickTimer = undefined;
		if (state.promptBalance <= 0) checkSilentCalls(state);
		scheduleTick(state);
	}, TICK_MS);
	state.tickTimer.unref?.();
}

function checkSilentCalls(state: AutoBgState) {
	const now = Date.now();
	for (const call of state.watched.values()) {
		const silent = now - call.lastActivityAt;
		if (silent >= STALL_S * 1000 && !call.silenceHandled) {
			call.silenceHandled = true;
			announceStall(state, call, silent, now);
		}
		if (NEVER_ABORT.has(call.toolName) || ABORT_S <= 0) continue;
		if (silent >= ABORT_S * 1000 && !call.abortDecided) {
			call.abortDecided = true;
			handleAbortThreshold(state, call, silent);
		}
	}
}

// A tool has separate limits for warnings and automatic stops.
function announceStall(state: AutoBgState, call: Watch, silent: number, now: number) {
	const sent = state.stallNotes.get(call.toolName) ?? 0;
	if (sent >= MAX_STALL_NOTES) return;
	state.stallNotes.set(call.toolName, sent + 1);
	call.hadStallNotice = true;

	let last = "";
	if (sent + 1 >= MAX_STALL_NOTES) {
		last = ` Further stall notices for ${call.toolName} are muted this session; ` +
			"auto-abort protection still applies.";
	}
	let advice = "This tool is never auto-aborted; press Esc if you are sure it hung.";
	if (ABORT_S > 0 && !NEVER_ABORT.has(call.toolName)) {
		advice = `If it stays silent for ${formatDuration(ABORT_S * 1000)}, ` +
			"the run will be auto-aborted and the agent woken to adjust.";
	}
	safeNotify(
		state,
		`⏱ Tool ${call.toolName} has run ${formatDuration(now - call.startedAt)} ` +
			`(${formatDuration(silent)} with no progress). ${advice}${last}`,
		"warning",
	);
	// Send the warning as a steering message without waiting for the batch timer.
	wake(
		state,
		call.toolCallId,
		`[autobg] Note: tool ${call.toolName} ` +
			`has been silent for ${formatDuration(silent)} (still running). ` +
			"If this kind of tool is legitimately slow " +
			"(one long call, no progress channel), " +
			"prefer smaller or stepwise invocations over queuing more of the same; " +
			"a true hang is auto-aborted " +
			`at ${formatDuration(ABORT_S * 1000)} and reported.${last}`,
		"steer",
	);
}

function handleAbortThreshold(state: AutoBgState, call: Watch, silent: number) {
	const aborts = state.abortCount.get(call.toolName) ?? 0;
	if (aborts >= MAX_AUTO_ABORTS) {
		safeNotify(
			state,
			`⏱ Tool ${call.toolName} silent again for ${formatDuration(silent)}; ` +
				`auto-abort cap reached (${aborts}), no further auto-aborts — ` +
				"press Esc if you are sure it hung.",
			"warning",
		);
		wake(
			state,
			call.toolCallId,
			`[autobg] Tool ${call.toolName} is silent again for ${formatDuration(silent)}. ` +
				`Its auto-abort cap (${aborts}) is reached; this call will not be aborted. ` +
				"Decide yourself: take a different approach, " +
				"check the tool's dependencies, or ask the user to press Esc.",
		);
		return;
	}

	state.abortCount.set(call.toolName, aborts + 1);
	let cap = "";
	if (aborts + 1 >= MAX_AUTO_ABORTS) {
		cap = `Auto-abort cap for this tool reached (${aborts + 1}); ` +
			"no further auto-aborts this session.";
	}
	wake(
		state,
		call.toolCallId,
		`[autobg] Tool ${call.toolName} has been silent for ${formatDuration(silent)} ` +
			"— judged hung; the run was auto-aborted " +
			"(completed tool results and session history are preserved). " +
			"Proceed differently: check whether the tool applies / " +
			"its args trigger an interactive wait / its backing service is up; " +
			`tell the user the situation when needed. ${cap}`,
	);
	try {
		call.context.abort();
	} catch (e) {
		safeNotify(
			state,
			`[autobg] abort failed for ${call.toolName}: ${String(e).slice(0, 120)}`,
			"error",
		);
	}
}

// 5. Notify the user or send a message to the model

function safeNotify(state: AutoBgState, msg: string, kind: NoticeKind = "info") {
	try {
		state.uiContext?.ui?.notify?.(msg, kind);
	} catch {
		console.error("[autobg] UI notification failed");
	}
}

// Send steering messages now. Collect follow-ups until the batch is flushed.
export function wake(state: AutoBgState, key: string, msg: string, mode: "followUp" | "steer" = "followUp") {
	if (mode === "steer") sendWake(state, key, stamped(msg), mode);
	else state.queueFollowUp(stamped(msg));
}

function stamped(msg: string) {
	return `${msg}\n(sent ${stampNow()})`;
}

function batchHeader(count: number) {
	if (count < 2) return "";
	return `[autobg] ${count} notices arrived close together — sent as one message:\n\n`;
}

export function flushWakes(state: AutoBgState) {
	const notices = state.takeWakes();
	if (!notices.length) return;
	const body = batchHeader(notices.length) + notices.join("\n\n");
	sendWake(state, "batch", body, "followUp");
}

// Warn once per key in this instance. All follow-up batches share "batch".
function sendWake(state: AutoBgState, key: string, text: string, mode: "followUp" | "steer") {
	try {
		if (typeof state.pi.sendUserMessage !== "function") {
			if (!state.wakeFailAnnounced.has(key)) {
				state.wakeFailAnnounced.add(key);
				safeNotify(
					state,
					`[autobg] sendUserMessage unavailable — cannot wake agent for ${key}`,
					"warning",
				);
			}
			return;
		}
		state.pi.sendUserMessage(text, { deliverAs: mode });
	} catch (e) {
		if (!state.wakeFailAnnounced.has(key)) {
			state.wakeFailAnnounced.add(key);
			safeNotify(state, `[autobg] wake for ${key} failed: ${String(e).slice(0, 120)}`, "error");
		}
	}
}

function formatDuration(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m${s % 60}s`;
	return `${Math.floor(m / 60)}h${m % 60}m`;
}

// Record when the notice was created, including the local time zone.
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

// 6. Save task progress

// Only the first successful write creates a file. Respect later removals and replacements.
async function writeStatus(
	task: BackgroundTask,
	fields: Partial<Task>,
	retryOnBusy = fields.done === 1,
) {
	try {
		await withTaskLock(task.id, async () => {
			let status = task.initialStatus;
			if (!status) {
				try {
					status = JSON.parse(await fs.readFile(statusPath(task.id), "utf8")) as Task;
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
					throw error;
				}
				if (status.kind !== "bg" || status.id !== task.id) return;
			}
			await writeStatusAtomic({ ...status, ...fields, updated: Math.floor(Date.now() / 1000) });
			task.initialStatus = undefined;
		});
		if (!task.session.closed) task.session.statusWriteFails = 0;
	} catch (e) {
		// No more refreshes follow exit. Retry once without delaying the notification.
		if (retryOnBusy && e instanceof TaskLockBusyError) {
			setTimeout(writeStatus, FINAL_WRITE_RETRY_MS, task, fields, false);
			return;
		}
		if (task.session.closed) return;
		task.session.statusWriteFails++;
		if ((fields.done === 1 || task.session.statusWriteFails >= 3) && !task.session.statusFailAnnounced) {
			task.session.statusFailAnnounced = true;
			task.session.notify(
				`[autobg] cannot update ${task.id} (${String(e).slice(0, 120)}) ` +
					"— footer chip may be stale; see /task-status",
				"error",
			);
		}
	}
}

// 7. Remove old status files and logs

function scheduleSweep(state: AutoBgState, delay: number) {
	const timer = setTimeout(async () => {
		await scanBgArtifacts(Date.now(), state);
		// A shutdown or another session_start may have replaced this timer.
		if (state.cleanupTimer === timer) scheduleSweep(state, 3_600_000);
	}, delay);
	timer.unref?.();
	state.cleanupTimer = timer;
}

// Scan both directories even if one is missing or unreadable.
export async function scanBgArtifacts(nowMs = Date.now(), state?: AutoBgState) {
	const status = await sweepDirectory(STATUS_DIR, "status", nowMs);
	const logs = await sweepDirectory(BG_DIR, "log", nowMs);
	const failure = status.failure ?? logs.failure;
	if (!state) return { status: status.removed, logs: logs.removed };
	state.failedSweeps = failure ? state.failedSweeps + 1 : 0;
	if (state.failedSweeps === 3) {
		safeNotify(
			state,
			`[autobg] artifact sweep keeps failing (${failure}) ` +
				"— status/log files will accumulate",
			"warning",
		);
	}
	return { status: status.removed, logs: logs.removed };
}

async function sweepDirectory(directory: string, kind: "status" | "log", nowMs: number) {
	let removed = 0;
	let failure: string | undefined;
	let names: string[];
	try {
		names = await fs.readdir(directory);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") failure = String(error).slice(0, 120);
		return { removed, failure };
	}

	for (const name of names) {
		try {
			const file = path.join(directory, name);
			if (kind === "status") {
				if (!name.startsWith("bg-") || !name.endsWith(".json")) continue;
				if (!(await isExpiredStatus(file, nowMs))) continue;
				// A writer may have refreshed or replaced this file since the scan.
				await withTaskLock(path.basename(name, ".json"), async () => {
					if (!(await isExpiredStatus(file, nowMs))) return;
					await fs.unlink(file);
					removed++;
				});
			} else {
				if (!name.endsWith(".log")) continue;
				const { mtimeMs } = await fs.stat(file);
				if (nowMs - mtimeMs <= KEEP_LOG_S * 1000) continue;
				await withLogLock(file, async () => {
					if (nowMs - (await fs.stat(file)).mtimeMs <= KEEP_LOG_S * 1000) return;
					await fs.rm(file, { force: true });
					removed++;
				});
			}
		} catch (error) {
			// A writer still owns this log, even if it has stopped growing.
			if (kind === "log" && error instanceof TaskLockBusyError) continue;
			// Files can disappear or be partially written while a sweep is running.
			if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") continue;
			failure ??= String(error).slice(0, 120);
		}
	}
	return { removed, failure };
}

// STATUS_DIR is shared. Only completed background tasks belong to this sweep.
async function isExpiredStatus(file: string, nowMs: number) {
	const task = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
	if (task?.kind !== "bg") return false;
	if (typeof task.total !== "number" || task.total <= 0) return false;
	if (typeof task.done !== "number" || task.done < task.total) return false;
	const updated = typeof task.updated === "number" ? task.updated : 0;
	return nowMs / 1000 - updated > KEEP_DONE_S;
}

// 8. Startup advice and settings

// pi supplies the server list. Report each missing timeout once.
function adviseMcp(state: AutoBgState) {
	const missing: string[] = [];
	try {
		for (const server of state.pi.getMcpServers?.() ?? []) {
			if (server.config?.timeout !== undefined || state.advisedServers.has(server.name)) continue;
			missing.push(server.name);
			state.advisedServers.add(server.name);
		}
		if (!missing.length) return;
		safeNotify(
			state,
			`[autobg] MCP servers without an explicit "timeout" (pi default: 60 s): ` +
				`${missing.join(", ")}. ` +
				"A call that legitimately needs longer may be cut off before it finishes.",
		);
	} catch (error) {
		safeNotify(state, `[autobg] cannot check MCP timeouts: ${String(error).slice(0, 120)}`, "warning");
	}
}

function reportConfiguration(state: AutoBgState) {
	if (envIssues.length) {
		safeNotify(state, `[autobg] ignored invalid env: ${envIssues.join("; ")}`, "error");
	}
	if (!BASH_TAKEOVER_OFF || state.deferAnnounced) return;
	state.deferAnnounced = true;
	safeNotify(
		state,
		`[autobg] ${DEFER_SOURCE} — bash takeover skipped (owner: sandbox or builtin); ` +
			"stall watch + MCP guard active",
	);
}

const envIssues: string[] = [];
// Bad settings are reported when pi opens a session.
function envNum(name: string, def: number, min: number, max: number): number {
	const raw = process.env[name];
	if (raw === undefined) return def;
	if (raw.trim() === "") {
		envIssues.push(`${name}="" → ${def}`);
		return def;
	}
	const v = Number(raw);
	if (!Number.isFinite(v) || v < min) {
		envIssues.push(`${name}="${raw}" invalid/below ${min} → ${def}`);
		return def;
	}
	if (v > max) {
		envIssues.push(`${name}=${raw} above max ${max} → clamped`);
		return max;
	}
	return v;
}

// Bash execution and handoff
const DEMOTE_MS = envNum("PI_AUTOBG_DEMOTE_MS", 120_000, 10_000, 36_000_000);
const EXIT_GRACE_MS = 100; // Wait for quiet output after foreground exit.
const BG_EXIT_GRACE_MS = 500; // bg finish: let the log flush
const RELOAD_WAIT_MS = 60_000; // Give up on a reload that never brings the plugin back.

const bashSetting = process.env.PI_AUTOBG_BASH;
const gondolin = process.argv.includes("--gondolin");
const BASH_TAKEOVER_OFF = gondolin || bashSetting === "off";
const DEFER_SOURCE = bashSetting === "off" ? "PI_AUTOBG_BASH=off" : "--gondolin";
if (bashSetting !== undefined && bashSetting !== "off") {
	if (gondolin) {
		envIssues.push(`PI_AUTOBG_BASH="${bashSetting}" ignored — --gondolin forces defer`);
	} else if (bashSetting === "") {
		envIssues.push('PI_AUTOBG_BASH="" → bash takeover kept');
	} else {
		envIssues.push(
			`PI_AUTOBG_BASH="${bashSetting}" invalid → bash takeover kept ` +
				`(only "off" is recognized)`,
		);
	}
}

// Background task progress and logs
const FINAL_WRITE_RETRY_MS = 1000;
const TOUCH_S = envNum("PI_AUTOBG_TOUCH_S", 30, 10, 600);
// Warn once per silent period. Each chunk starts a new period, even past the cap.
const BG_STUCK_S = envNum("PI_AUTOBG_BG_STUCK_S", 1800, 60, 86400);
const TAIL_BYTES = 32_768;
const MAX_LOG_BYTES = Math.floor(envNum("PI_AUTOBG_MAX_LOG_KB", 65_536, 1, 16_777_216) * 1024);
const TRUNCATION = `log truncated at ${MAX_LOG_BYTES / 1024} KiB`;
const LOG_MARKER = Buffer.from(`\n[autobg] ${TRUNCATION} (PI_AUTOBG_MAX_LOG_KB)\n`);
const LOG_TAIL_BYTES = Math.min(TAIL_BYTES, Math.floor((MAX_LOG_BYTES - LOG_MARKER.length) / 2));
const BG_DIR = process.env.PI_AUTOBG_DIR
	? process.env.PI_AUTOBG_DIR.replace(/^~/, os.homedir())
	: path.join(os.homedir(), ".pi", "agent", "bg");

// Artifact retention
const KEEP_DONE_S = envNum("PI_AUTOBG_KEEP_DONE_MIN", 60, 1, 1440) * 60;
const KEEP_LOG_S = envNum("PI_AUTOBG_KEEP_LOG_H", 24, 1, 720) * 3600;
const CLEANUP_ENABLED = (process.env.PI_AUTOBG_CLEANUP ?? "1") !== "0";

// Tool stall watch
const TICK_MS = envNum("PI_AUTOBG_TICK_MS", 5_000, 1_000, 60_000);
const STALL_S = envNum("PI_AUTOBG_STALL_S", 180, 30, 86_400);
const ABORT_S = envNum("PI_AUTOBG_ABORT_S", 600, 60, 86_400);
const MAX_AUTO_ABORTS = envNum("PI_AUTOBG_MAX_AUTO_ABORTS", 2, 1, 100);
const MAX_STALL_NOTES = envNum("PI_AUTOBG_MAX_STALL_NOTES", 2, 1, 100);

const NEVER_ABORT = new Set<string>();
for (const name of (process.env.PI_AUTOBG_NEVER_ABORT ?? "").split(",")) {
	if (name.trim()) NEVER_ABORT.add(name.trim());
}
const SKIP_WATCH = new Set(["bash", "powershell", "read", "write", "edit", "grep", "find", "ls"]);
// Watch bash when the built-in tool or another extension runs it.
if (BASH_TAKEOVER_OFF) SKIP_WATCH.delete("bash");

// Follow-up notices can share one model turn. Steer notices go out immediately.
const WAKE_BATCH_MS = envNum("PI_AUTOBG_WAKE_BATCH_MS", 2000, 100, 30_000);
// Split before adding another notice. A single notice stays intact.
const WAKE_BATCH_MAX_CHARS = 12_000;
