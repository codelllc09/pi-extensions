// Short-lived evidence for NEW / MOD. Only a declared delivery can become a card.
import { hash } from "node:crypto";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { pathKey, type Artifact, type FileStatus } from "./declarations.ts";

type Tool = "write" | "edit";
// null means confirmed absent. Undefined means the observation was inconclusive.
type Snapshot = { size: number; stamp: string; digest?: string } | null | undefined;
type FileState = { before: Snapshot; after: Snapshot; singleEdit: boolean; rejected?: Snapshot };
type Observation = { before: Snapshot; order: number };
type Batch = { active: number; prior?: FileState; first?: Observation; created?: boolean; rejected?: Snapshot };
type Pending = Observation & { path: string; tool: Tool; batch: Batch; confirmed?: boolean; after?: Snapshot };

export class FileBadges {
	private readonly cwd: string;
	private readonly pending = new Map<string, Pending>();
	private readonly batches = new Map<string, Batch>();
	private readonly files = new Map<string, FileState>();
	private sequence = 0;
	private remaining = 8 * 1024 * 1024;

	constructor(cwd: string) {
		this.cwd = cwd;
	}

	annotate(files: Artifact[]) {
		for (const file of files) {
			const status = this.status(file.path);
			if (status) file.status = status;
		}
	}

	forget(files: Artifact[]) {
		for (const file of files) this.files.delete(pathKey(file.path));
	}

	begin(id: string, input: unknown, tool: Tool) {
		this.discard(id);
		const path = localPath(input, this.cwd);
		if (!path) return;
		const key = pathKey(path);
		const batch = this.batches.get(key) ?? { active: 0, prior: this.files.get(key) };
		batch.active++;
		this.batches.set(key, batch);
		this.pending.set(id, { path, tool, batch, before: this.snapshot(path), order: ++this.sequence });
	}

	// A later hook can delay or veto a result. Observe the output now and only
	// credit it at tool_execution_end. A concurrent write may already have replaced it.
	confirm(id: string, input: unknown, tool: Tool, content?: unknown) {
		const call = this.pending.get(id);
		if (!call || call.tool !== tool || call.path !== localPath(input, this.cwd)) return;
		call.confirmed = true;
		const after = this.snapshot(call.path);
		if (after && tool === "write" && typeof content === "string") {
			if (after.size !== Buffer.byteLength(content)) return;
			if (after.digest && after.digest !== hash("sha256", content)) return;
		}
		call.after = after;
	}

	finish(id: string, failed: boolean, tool: Tool) {
		const call = this.discard(id);
		if (!call) return;
		const { path, batch, order } = call;
		const key = pathKey(path);
		if (failed || !call.confirmed || call.tool !== tool) {
			const last = this.files.get(key);
			// A cancelled call may have changed the file. Keep the original baseline
			// but never credit these bytes to a delayed success on the same path.
			if (call.after && !sameSnapshot(call.after, last?.after)) {
				batch.rejected = call.after;
				if (last) last.rejected = batch.rejected;
			}
			return;
		}
		// Keep the earliest successful baseline, even if its result arrived last.
		const { first, prior } = batch;
		if (!first || order < first.order) batch.first = { order, before: call.before };
		if (tool === "write" && call.before === null) batch.created = true;
		let before = batch.first?.before;
		if (before === null && !batch.created) before = undefined;
		if (prior) {
			// Withhold a badge if another writer intervened between tool calls.
			const known = continuous(prior.after, before) || continuous(prior.before, before) ||
				Boolean(before && prior.rejected && sameSnapshot(before, prior.rejected));
			before = known ? prior.before : undefined;
		}
		const current = this.snapshot(path);
		const after = sameSnapshot(call.after, current) ? call.after : this.files.get(key)?.after;
		this.files.set(key, { before, after, rejected: batch.rejected, singleEdit: !first && !prior && tool === "edit" });
	}

	private discard(id: string) {
		const call = this.pending.get(id);
		if (!call) return;
		this.pending.delete(id);
		if (--call.batch.active === 0) this.batches.delete(pathKey(call.path));
		return call;
	}

	private status(path: string): FileStatus | undefined {
		const key = pathKey(path);
		const file = this.files.get(key);
		if (!file || this.batches.has(key)) return;
		const { before, after, singleEdit } = file;
		if (!after || before === undefined || sameSnapshot(after, file.rejected) ||
			!sameSnapshot(after, this.snapshot(path))) return;
		if (before === null) return "new";
		if (before.size !== after.size) return "modified";
		if (before.digest && after.digest) return before.digest === after.digest ? undefined : "modified";
		// Pi rejects identical edits. For several writes the file could have been restored.
		if (singleEdit && before.stamp !== after.stamp) return "modified";
	}

	// Read at most one extra byte to detect growth. Retain no file contents.
	private snapshot(path: string): Snapshot {
		const info = metadata(path);
		if (!info || info.size > 256 * 1024 || info.size + 1 > this.remaining) return info;
		const bytes = Buffer.alloc(info.size + 1);
		this.remaining -= bytes.length;
		try {
			const fd = openSync(path, "r");
			try {
				if (readSync(fd, bytes) !== info.size) return;
				return { ...info, digest: hash("sha256", bytes.subarray(0, info.size)) };
			} finally {
				closeSync(fd);
			}
		} catch {
			// A failed read cannot establish that the file was absent.
		}
	}
}

function metadata(path: string): Snapshot {
	try {
		const stat = statSync(path, { bigint: true });
		if (stat.isFile()) {
			return { size: Number(stat.size), stamp: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":") };
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
	}
}

function sameSnapshot(a: Snapshot, b: Snapshot) {
	if (!a || !b) return !a && !b;
	if (a.digest && b.digest) return a.digest === b.digest;
	return a.stamp === b.stamp;
}

function continuous(a: Snapshot, b: Snapshot) {
	if (!a || !b) return a === null && b === null;
	return sameSnapshot(a, b);
}

const unicodeSpaces = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g;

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
