// Compare the first preflight and last successful result for each path, never the whole worktree.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, relative, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { generateDiffString, VERSION } from "@earendil-works/pi-coding-agent";

type Counts = { added: number; removed: number };
type Status = "new" | "modified";
export type Change = { path: string; counts: Counts | null; status?: Status };
// null means verified missing. Undefined means the observation was inconclusive.
type Snapshot = { size: number; bytes?: Buffer; stamp: string } | null | undefined;
type TextSnapshot = string | null | undefined;
type Observation = { before: Snapshot; order: number };
type Batch = { active: number; prior?: FileState; first?: Observation; created?: boolean };
type Pending = Observation & { path: string; batch: Batch };
type FileState = { path: string; before: Snapshot; after: Snapshot; editCounts?: Counts };

export class Changes {
	private sequence = 0;
	private pending = new Map<string, Pending>();
	private batches = new Map<string, Batch>();
	private files = new Map<string, FileState>();
	private remaining = 8 * 1024 * 1024;

	private readonly cwd: string;

	constructor(cwd: string) {
		this.cwd = cwd;
	}

	begin(id: string, input: unknown) {
		const path = localPath(input, this.cwd);
		if (!path) return;
		this.discard(id);
		const key = pathKey(path);
		const batch = this.batches.get(key) ?? { active: 0, prior: this.files.get(key) };
		batch.active++;
		this.batches.set(key, batch);
		this.pending.set(id, { path, batch, before: this.snapshot(path), order: ++this.sequence });
	}

	discard(id: string) {
		const call = this.pending.get(id);
		if (!call) return;
		this.pending.delete(id);
		if (--call.batch.active === 0) this.batches.delete(pathKey(call.path));
	}

	finish(id: string, input: unknown, details?: unknown, tool: "write" | "edit" = "write") {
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
				call.batch = { active: 0, prior: this.files.get(pathKey(actual)) };
			}
		}
		const { path, batch, order } = call;
		const key = pathKey(path);
		const after = this.snapshot(path);
		if (after === null && call.before == null) return;

		// Calls on one path belong to the same batch until all of them have ended.
		// Results may arrive out of order. Only successful calls contribute a baseline.
		const { first, prior } = batch;
		if (!first || order < first.order) batch.first = { order, before: call.before };
		if (tool === "write" && call.before === null) batch.created = true;
		let before = batch.first?.before;
		if (before === null && !batch.created) before = undefined;
		if (prior) {
			// Drop attribution when an unobserved writer intervened between batches.
			const known = continuous(prior.after, before) || continuous(prior.before, before)
				|| sameBytes(after, prior.before);
			before = known ? prior.before : undefined;
		}
		const diff = details && typeof details === "object" && "diff" in details ? details.diff : undefined;
		const editCounts = !first && !prior && typeof diff === "string" ? countDiff(diff) : undefined;
		this.files.set(key, { path, before, after, editCounts });
	}

	forget(paths: string[]) {
		for (const path of paths) this.files.delete(pathKey(path));
	}

	status(path: string) {
		const file = this.files.get(pathKey(path));
		if (file) return fileStatus(file);
	}

	summary(delivered: string[] = []): Change[] {
		const excluded = new Set(delivered.map(pathKey));
		const changes: Change[] = [];
		for (const [key, file] of this.files) {
			if (excluded.has(key)) continue;
			const { path, before, after, editCounts } = file;
			if (sameBytes(before, after)) continue;
			const counts = editCounts ?? lineCounts(text(before), text(after));
			const status = fileStatus(file);
			changes.push({ path: relative(this.cwd, path) || path, counts, ...(status && { status }) });
		}
		return changes;
	}

	// Bound reads even for growing files. Retain no file contents in session entries.
	private snapshot(path: string): Snapshot {
		let stat;
		try {
			stat = statSync(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			return;
		}
		if (!stat.isFile()) return;
		const { size } = stat;
		const stamp = [stat.dev, stat.ino, stat.mtimeMs, stat.ctimeMs].join(":");
		if (size + 1 > this.remaining || size > 256 * 1024) return { size, stamp };
		const bytes = Buffer.alloc(size + 1);
		this.remaining -= bytes.length;
		try {
			const fd = openSync(path, "r");
			try {
				if (readSync(fd, bytes) !== size) return;
			} finally {
				closeSync(fd);
			}
			return { size, stamp, bytes: bytes.subarray(0, size) };
		} catch {
			// A failed read after stat cannot establish that the file was absent.
		}
	}
}

function sameBytes(a: Snapshot, b: Snapshot) {
	return !!a?.bytes && !!b?.bytes && a.bytes.equals(b.bytes);
}

// A matching stat can connect consecutive calls but cannot prove equal contents.
function continuous(a: Snapshot, b: Snapshot) {
	if (!a || !b) return a === null && b === null;
	if (a.bytes && b.bytes) return sameBytes(a, b);
	return a.stamp === b.stamp && a.size === b.size;
}

function fileStatus({ before, after, editCounts }: FileState): Status | undefined {
	if (!after || before === undefined) return;
	if (before === null) return "new";
	if (before.bytes && after.bytes) return sameBytes(before, after) ? undefined : "modified";
	if (before.size !== after.size || editCounts?.added || editCounts?.removed) return "modified";
}

function text(snapshot: Snapshot): TextSnapshot {
	if (!snapshot) return snapshot;
	const { bytes } = snapshot;
	if (!bytes || bytes.includes(0)) return;
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		// Binary data can still establish a change without a line count.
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

export function lineCounts(before: TextSnapshot, after: TextSnapshot): Counts | null {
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
