// Compare the first preflight and last successful result for each path, never the whole worktree.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, relative, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { generateDiffString } from "@earendil-works/pi-coding-agent";

type Counts = { added: number; removed: number };
export type Change = { path: string; counts: Counts | null };
type Snapshot = string | null | undefined; // null means missing, undefined means unknown
type Pending = { path: string; before: Snapshot };
type FileState = Pending & { after: Snapshot; editCounts?: Counts };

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
		if (path) this.pending.set(id, { path, before: this.snapshot(path) });
	}

	discard(id: string) {
		this.pending.delete(id);
	}

	finish(id: string, input: unknown, details?: unknown) {
		const call = this.pending.get(id);
		this.discard(id);
		if (!call || call.path !== localPath(input, this.cwd)) return;
		const { path } = call;
		const key = pathKey(path);
		const previous = this.files.get(key);
		const after = this.snapshot(path);
		if (previous) {
			// If another writer intervened between calls, don't attribute their lines to Pi.
			if (previous.after !== call.before && previous.before !== call.before) previous.before = undefined;
			previous.after = after;
			previous.editCounts = undefined;
		} else {
			const diff = details && typeof details === "object" && "diff" in details ? details.diff : undefined;
			const editCounts = typeof diff === "string" ? countDiff(diff) : undefined;
			this.files.set(key, { ...call, after, editCounts });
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
			if (!stat.isFile() || stat.size > Math.min(this.remaining, 256 * 1024)) return;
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

function pathKey(path: string) {
	return process.platform === "win32" ? path.toLowerCase() : path;
}

export function localPath(input: unknown, cwd: string, platform = process.platform) {
	if (typeof input !== "string" || !input) return;
	const paths = platform === "win32" ? win32 : posix;
	let path = input;
	if (path.startsWith("file://")) {
		try {
			path = fileURLToPath(path, { windows: platform === "win32" });
		} catch {
			return;
		}
	}
	if (/[\p{Cc}\p{Bidi_Control}]/u.test(path)) return;
	if (platform === "win32") {
		path = path.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/|$)/i, "$1:/");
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
	for (const line of diff.split("\n")) {
		if (line.startsWith("+")) added++;
		if (line.startsWith("-")) removed++;
	}
	return { added, removed };
}

export function lineCounts(before: Snapshot, after: Snapshot): Counts | null {
	if (before === undefined || typeof after !== "string") return null;
	const lines = (text: string) => (text.match(/\n/g)?.length ?? 0) + (text && !text.endsWith("\n") ? 1 : 0);
	if (!before) return { added: lines(after), removed: 0 };
	if (!after) return { added: 0, removed: lines(before) };
	// Avoid quadratic work on large rewrites. Never guess a missing total.
	if (lines(before) + lines(after) > 3000) return null;
	return countDiff(generateDiffString(before, after, 0).diff);
}
