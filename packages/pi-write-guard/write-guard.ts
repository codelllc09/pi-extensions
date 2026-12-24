/**
 * write-guard — read-before-write enforcement (Claude Code parity for pi)
 *
 * pi's built-in write tool overwrites files with no freshness check. A model
 * holding a stale or partial in-memory view can silently drop chunks of an
 * existing file — the classic "overwrite from memory" failure of smaller
 * models. Claude Code guards this ("Write requires prior read if the file
 * already exists"); this extension ports that rule.
 *
 * Policy — a `write` over an existing non-empty file is blocked unless:
 *   - the model read the file this session AND the file has not been
 *     modified since that read (mtime check), or
 *   - the model itself wrote/edited the file this session (its own writes
 *     self-heal the registry, so consecutive writes never self-block).
 * New files and empty files always pass. Blocked calls return an actionable
 * reason; the model re-reads and retries.
 *
 * Mechanics:
 *   tool_call   write → gate against the registry
 *   tool_result read/write/edit → success records the file's mtime
 *   session_start / session_shutdown → reset this instance's state
 *
 * Killswitch: PI_WRITE_GUARD=off disables everything (no hooks fire).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export function resolvePath(p: string, ctx: ExtensionContext): string {
	if (process.platform === "win32") return resolveWindowsPath(p, ctx);
	let s = p.trim();
	if (s.startsWith("~/")) s = path.join(os.homedir(), s.slice(2));
	return path.isAbsolute(s) ? s : path.resolve(ctx.cwd, s);
}

// Pi 1.11 writes names literally. Older tools normalized spaces and removed one leading @.
export function windowsToolInput(p: string, version: string): string {
	const [major, minor] = version.split(".", 2).map(Number);
	if (major === 1 && minor < 11) {
		return p.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ").replace(/^@/, "");
	}
	return p;
}

// Match the Windows drive forms and file URLs accepted by Pi's write tool.
function resolveWindowsPath(p: string, ctx: ExtensionContext): string {
	let s = p;
	if (!s.includes("\\")) {
		// Git Bash, WSL and Cygwin spell the drive as /d, /mnt/d or /cygdrive/d.
		const drive = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(s);
		if (drive) s = drive[1].toUpperCase() + ":/" + (drive[2] ?? "");
	}
	if (s === "~") return os.homedir();
	if (s.startsWith("~/") || s.startsWith("~\\")) s = path.join(os.homedir(), s.slice(2));
	if (s.startsWith("file://")) s = fileURLToPath(s);
	return path.isAbsolute(s) ? path.resolve(s) : path.resolve(ctx.cwd, s);
}

// Windows drive and file names may differ in case between read and write.
// Use the actual entry's spelling without merging distinct case-sensitive files.
function historyKey(abs: string): string {
	if (process.platform !== "win32") return abs;
	try {
		return fs.realpathSync.native(abs);
	} catch {
		return abs;
	}
}

/** Freshness lookup that never throws; unknown/failed stats return null. */
export function mtimeOf(abs: string): number | null {
	try {
		const st = fs.statSync(abs);
		return st.isFile() ? st.mtimeMs : null;
	} catch {
		return null;
	}
}

/**
 * The gate as a pure decision.
 *   size   — current file size in bytes, -1 when missing or not a regular file
 *   seenAt — mtime recorded when the model last read/wrote the file, undefined if never
 *   cur    — mtime now, null when the file no longer resolves
 */
export function decide(size: number, seenAt: number | undefined, cur: number | null, display: string): { block: true; reason: string } | null {
	// New file, non-regular file, or empty file: nothing to lose, pass.
	if (size <= 0) return null;
	if (seenAt === undefined) {
		return {
			block: true,
			reason:
				`write blocked: ${display} already exists (${size} bytes) and has not been read this session. ` +
				`Read it first, then overwrite — or use edit for targeted changes.`,
		};
	}
	if (cur !== null && cur > seenAt + 1) {
		return {
			block: true,
			reason:
				`write blocked: ${display} changed on disk after the last read. ` +
				`Re-read the file to refresh your view, then retry.`,
		};
	}
	// Fresh read, or model wrote it itself and nothing external touched it.
	return null;
}

export default function (pi: ExtensionAPI) {
	if (process.env.PI_WRITE_GUARD === "off") return;
	if (process.platform === "win32") {
		// Only Windows needs the host version. Keep Linux registration synchronous.
		return import("@earendil-works/pi-coding-agent").then(({ VERSION }) =>
			registerHooks(pi, (p, ctx) => resolvePath(windowsToolInput(p, VERSION), ctx)),
		);
	}
	registerHooks(pi, resolvePath);
}

function registerHooks(pi: ExtensionAPI, resolveToolPath: typeof resolvePath) {
	// The host can reuse this module for independent extension instances.
	const known = new Map<string, number>();
	const pending = new Set<string>();
	let active = true;

	pi.on("session_start", () => {
		active = true;
		known.clear();
		pending.clear();
	});
	pi.on("session_shutdown", () => {
		active = false;
		known.clear();
		pending.clear();
	});

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName === "read" || event.toolName === "edit") {
			if (active) pending.add(event.toolCallId);
			return;
		}
		if (event.toolName !== "write") return;
		const input = event.input as { path?: string };
		if (!input?.path) return;

		const abs = resolveToolPath(input.path, ctx);
		const size = (() => {
			try {
				const st = fs.statSync(abs);
				return st.isFile() ? st.size : -1;
			} catch {
				return -1;
			}
		})();
		const verdict = decide(size, known.get(historyKey(abs)), mtimeOf(abs), input.path);
		if (verdict) return verdict;
		if (active) pending.add(event.toolCallId);
	});

	pi.on("tool_result", async (event, ctx) => {
		// Pi can route a late result to the replacement runner after a reload.
		if (!active || (event.toolCallId && !pending.delete(event.toolCallId))) return;
		if (event.isError) return;
		const input = event.input as { path?: string } | undefined;
		if (!input?.path) return;

		if (event.toolName === "read" || event.toolName === "write" || event.toolName === "edit") {
			const abs = resolveToolPath(input.path, ctx);
			const m = mtimeOf(abs);
			// read success on a not-yet-existing path is harmless: skip.
			if (m !== null) known.set(historyKey(abs), m);
		}
	});
}
