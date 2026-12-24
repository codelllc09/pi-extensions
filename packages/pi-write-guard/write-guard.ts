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
	const name = normalizePath(p);
	return path.isAbsolute(name) ? path.resolve(name) : path.resolve(normalizePath(ctx.cwd), name);
}

const UNICODE_SPACES = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g;

// Pi 1.11 writes names literally. Older tools normalized spaces and removed one leading @.
export function toolInput(p: string, version: string): string {
	const [major, minor] = version.split(".", 2).map(Number);
	if (major === 1 && minor < 11) {
		return p.replace(UNICODE_SPACES, " ").replace(/^@/, "");
	}
	return p;
}

// Match the write tool. Spaces at either end can be part of the filename.
function normalizePath(s: string): string {
	if (process.platform === "win32" && !s.includes("\\")) {
		// Git Bash, WSL and Cygwin spell the drive as /d, /mnt/d or /cygdrive/d.
		const drive = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(s);
		if (drive) s = drive[1].toUpperCase() + ":/" + (drive[2] ?? "");
	}
	if (s === "~") return os.homedir();
	if (s.startsWith("~/") || (process.platform === "win32" && s.startsWith("~\\"))) {
		return path.join(os.homedir(), s.slice(2));
	}
	return s.startsWith("file://") ? fileURLToPath(s) : s;
}

// Both hosts try these spellings in order. Writes never use a fallback.
function spellings(name: string): string[] {
	const nfd = name.normalize("NFD");
	return [
		name.replace(/ (AM|PM)\./gi, "\u202f$1."),
		nfd,
		name.replaceAll("'", "’"),
		nfd.replaceAll("'", "’"),
	];
}

function resolveToolPath(tool: string, input: string, ctx: ExtensionContext, version: string): string {
	const exact = resolvePath(toolInput(input, version), ctx);
	const legacyRead = version.startsWith("1.10.") && tool === "read";
	const currentLookup = version.startsWith("1.11.") && (tool === "read" || tool === "edit");
	if (!legacyRead && !currentLookup) return exact;

	// Pi 1.10 varies the resolved path. Pi 1.11 varies only the user-supplied
	// spelling, including decoded URL names, then tries ordinary spaces.
	let name = legacyRead ? exact : input;
	if (name.startsWith("file://")) name = fileURLToPath(name);
	const candidates = new Set([name, ...spellings(name)]);
	const plain = name.replace(UNICODE_SPACES, " ");
	if (currentLookup && name !== plain) {
		for (const value of [plain, ...spellings(plain)]) candidates.add(value);
	}
	if (candidates.size === 1) return exact;
	for (const spelling of candidates) {
		const candidate = spelling === name ? exact : resolvePath(spelling, ctx);
		try {
			if (legacyRead) fs.accessSync(candidate);
			else fs.lstatSync(candidate);
			return candidate;
		} catch (error) {
			// Never guess another file when the first spelling cannot be inspected.
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return exact;
		}
	}
	return exact;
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
	// Restoring an older file can move mtime backwards.
	if (cur !== null && Math.abs(cur - seenAt) > 1) {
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

export default async function (pi: ExtensionAPI) {
	if (process.env.PI_WRITE_GUARD === "off") return;
	const { VERSION } = await import("@earendil-works/pi-coding-agent");
	registerHooks(pi, VERSION);
}

function registerHooks(pi: ExtensionAPI, version: string) {
	// The host can reuse this module for independent extension instances.
	const known = new Map<string, number>();
	// Pi passes the same validated input to both hooks. Tool IDs can repeat or be empty.
	let pending = new WeakMap<object, { tool: string; abs: string; readMtime?: number | null }>();
	let active = true;

	pi.on("session_start", () => {
		active = true;
		known.clear();
		pending = new WeakMap();
	});
	pi.on("session_shutdown", () => {
		active = false;
		known.clear();
		pending = new WeakMap();
	});

	pi.on("tool_call", async (event, ctx) => {
		const input = event.input as { path?: string };
		if (!input?.path) return;
		const tool = event.toolName;
		if (tool !== "read" && tool !== "edit" && tool !== "write") return;
		const abs = resolveToolPath(tool, input.path, ctx, version);
		if (tool !== "write") {
			if (active) pending.set(input, { tool, abs, readMtime: tool === "read" ? mtimeOf(abs) : undefined });
			return;
		}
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
		if (active) pending.set(input, { tool, abs });
	});

	pi.on("tool_result", async (event, ctx) => {
		// Pi can route a late result to the replacement runner after a reload.
		const input = event.input as { path?: string } | undefined;
		if (!active || !input?.path) return;
		const call = pending.get(input);
		pending.delete(input);
		if (!call || call.tool !== event.toolName || event.isError) return;

		// A different spelling may have appeared while Pi was reading.
		const abs = resolveToolPath(call.tool, input.path, ctx, version);
		if (abs !== call.abs) return;
		const m = mtimeOf(abs);
		const key = historyKey(abs);
		if (call.tool === "read" && call.readMtime !== m) {
			// Revoke the previous revision without erasing a newer successful read.
			if (known.get(key) === call.readMtime) known.delete(key);
			return;
		}
		if (m !== null) known.set(key, m);
	});
}
