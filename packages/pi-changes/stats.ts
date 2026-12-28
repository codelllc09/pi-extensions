// Compare the first preflight and last successful result for each path, never the whole worktree.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, relative, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { generateDiffString, VERSION } from "@earendil-works/pi-coding-agent";

type Counts = { added: number; removed: number };
export type Change = { path: string; counts: Counts | null };
type Snapshot = string | null | undefined; // null means missing, undefined means unknown
type Baseline = { path: string; before: Snapshot };
type Pending = Baseline & { follows: boolean };
type FileState = Baseline & { after: Snapshot; editCounts?: Counts };

export class Changes {
	private pending = new Map<string, Pending>();
	private files = new Map<string, FileState>();
	private remaining = 8 * 1024 * 1024;

	private readonly cwd: string;

	constructor(cwd: string) {
		this.cwd = cwd;
	}

	begin(id: string, input: unknown) {
		const path = localPath(input, this.cwd);
		if (!path) return;
		const before = this.snapshot(path);
		const previous = this.files.get(pathKey(path));
		// Parallel calls can all see the same snapshot before the first write completes.
		this.pending.set(id, { path, before, follows: !!previous && before === previous.after });
	}

	discard(id: string) {
		this.pending.delete(id);
	}

	finish(id: string, input: unknown, details?: unknown) {
		const call = this.pending.get(id);
		this.discard(id);
		if (!call || call.path !== localPath(input, this.cwd)) return;
		// Pi may find an alternate spelling for an edit. Only trust a matching pair of
		// patch headers for an equivalent name, and only when the requested path was absent.
		if (call.before === null && details && typeof details === "object" && "patch" in details) {
			const actual = editPath(call.path, details.patch, this.cwd);
			if (actual && actual !== call.path) {
				call.path = actual;
				call.before = undefined;
				call.follows = false;
			}
		}
		const { path } = call;
		const key = pathKey(path);
		const previous = this.files.get(key);
		const after = this.snapshot(path);
		if (after === null && call.before == null) return;
		if (previous) {
			// Keep the baseline even when a parallel write temporarily restores the file.
			// If another writer intervened between calls, don't attribute their lines to Pi.
			const known = call.follows || previous.after === call.before || previous.before === call.before;
			if (!known && after !== previous.before) previous.before = undefined;
			previous.after = after;
			previous.editCounts = undefined;
		} else {
			const diff = details && typeof details === "object" && "diff" in details ? details.diff : undefined;
			const editCounts = typeof diff === "string" ? countDiff(diff) : undefined;
			this.files.set(key, { path, before: call.before, after, editCounts });
		}
	}

	summary(delivered: string[] = []): Change[] {
		const excluded = new Set(delivered.map(pathKey));
		const changes: Change[] = [];
		for (const [key, file] of this.files) {
			if (excluded.has(key)) continue;
			const { path, before, after, editCounts } = file;
			if (typeof before === "string" && before === after) continue;
			const counts = editCounts ?? lineCounts(before, after);
			changes.push({ path: relative(this.cwd, path) || path, counts });
		}
		return changes;
	}

	// Bound reads even for growing files. Retain no file contents in session entries.
	private snapshot(path: string): Snapshot {
		try {
			const stat = statSync(path);
			if (!stat.isFile() || stat.size + 1 > this.remaining || stat.size > 256 * 1024) return;
			const bytes = Buffer.alloc(stat.size + 1);
			this.remaining -= bytes.length;
			const fd = openSync(path, "r");
			try {
				if (readSync(fd, bytes) !== stat.size) return;
			} finally {
				closeSync(fd);
			}
			const data = bytes.subarray(0, stat.size);
			if (!data.includes(0)) return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		}
	}
}

export function pathKey(path: string) {
	return process.platform === "win32" ? path.toLowerCase() : path;
}

const unicodeSpaces = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g;

function editPath(requested: string, patch: unknown, cwd: string) {
	if (typeof patch !== "string") return;
	const name = /^--- ([^\r\n]+)\n\+\+\+ \1\n/.exec(patch)?.[1];
	const actual = localPath(name, cwd);
	const spelling = (path: string) => path.normalize("NFD").replace(unicodeSpaces, " ").replace(/’/g, "'");
	if (actual && spelling(requested) === spelling(actual)) return actual;
}

export function localPath(input: unknown, cwd: string, platform = process.platform, version = VERSION) {
	if (typeof input !== "string" || !input) return;
	const paths = platform === "win32" ? win32 : posix;
	// Pi 1.10 strips a leading @ and normalizes Unicode spaces. Pi 1.11 keeps the spelling.
	let path = version.startsWith("1.10.") ? input.replace(/^@/, "").replace(unicodeSpaces, " ") : input;
	if (path === "~") return homedir();
	if (path.startsWith("file://")) {
		try {
			path = fileURLToPath(path, { windows: platform === "win32" });
		} catch {
			return;
		}
	}
	if (/[\p{Cc}\p{Bidi_Control}]/u.test(path)) return;
	if (platform === "win32") {
		if (!path.includes("\\")) path = path.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/|$)/i, "$1:/");
		if (/^[\\/]{2}/.test(path)) return;
	}
	if (path.startsWith("~/") || (platform === "win32" && path.startsWith("~\\"))) {
		path = paths.join(homedir(), path.slice(2));
	}
	return paths.resolve(cwd, path);
}

// Pi's display diff prefixes changed lines with a sign and line number.
function countDiff(diff: string): Counts {
	let added = 0;
	let removed = 0;
	for (let i = 0; i < diff.length;) {
		if (diff[i] === "+") added++;
		if (diff[i] === "-") removed++;
		const next = diff.indexOf("\n", i);
		if (next < 0) break;
		i = next + 1;
	}
	return { added, removed };
}

export function lineCounts(before: Snapshot, after: Snapshot): Counts | null {
	if (before === undefined || typeof after !== "string") return null;
	before = before?.replace(/\r(?!\n)/g, "\n") ?? null;
	after = after.replace(/\r(?!\n)/g, "\n");
	const lines = (text: string) => (text.match(/\n/g)?.length ?? 0) + (text && !text.endsWith("\n") ? 1 : 0);
	if (!before) return { added: lines(after), removed: 0 };
	if (!after) return { added: 0, removed: lines(before) };
	// Avoid quadratic work on large rewrites. Never guess a missing total.
	if (lines(before) + lines(after) > 3000) return null;
	return countDiff(generateDiffString(before, after, 0).diff);
}
