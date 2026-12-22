// The two pi extensions and the Python CLI share a lock for each task.
// Hold the lock from the first read through the final write or removal.

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export const STATUS_DIR = process.env.PI_TASK_STATUS_DIR
	? process.env.PI_TASK_STATUS_DIR.replace(/^~/, os.homedir())
	: path.join(os.homedir(), ".pi", "agent", "status");

export type Task = {
	id: string;
	label?: string;
	done: number;
	total: number;
	note?: string;
	updated?: number;
	/** Session ID of the owner, if known. */
	owner?: string;
	/** Skip stale reminders for "bg" tasks. autobg watches their logs. */
	kind?: string;
	/** Optional unit displayed in the task listing. */
	unit?: string;
};

export function statusPath(id: string) {
	return path.join(STATUS_DIR, `${id}.json`);
}

export class TaskLockBusyError extends Error {}

// Move the lock back to the private directory before removing its contents.
export async function withTaskLock<T>(id: string, action: () => Promise<T>): Promise<T> {
	await fs.mkdir(STATUS_DIR, { recursive: true });
	const lock = path.join(STATUS_DIR, `.task-${id}.lock`);
	const staging = await fs.mkdtemp(path.join(STATUS_DIR, ".task-lock-"));
	try {
		await fs.writeFile(path.join(staging, `writer-${process.pid}`), "");
		await acquireTaskLock(id, staging, lock);
		try {
			return await action();
		} finally {
			await fs.rename(lock, staging);
		}
	} finally {
		await fs.rm(staging, { recursive: true, force: true });
	}
}

// Publish the lock and its owner together. A rename cannot replace a nonempty directory.
async function acquireTaskLock(id: string, staging: string, lock: string) {
	for (let attempt = 0; attempt < 20; attempt++) {
		try {
			await fs.rename(staging, lock);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOTEMPTY" && code !== "EEXIST" && code !== "EPERM") throw error;
		}
		await removeAbandonedLock(lock);
		await new Promise(resolve => setTimeout(resolve, 10));
	}
	throw new TaskLockBusyError(`task "${id}" is busy — try again`);
}

// A crashed writer may leave a lock. Never take it from a slow but live process.
async function removeAbandonedLock(lock: string) {
	try {
		const entries = await fs.readdir(lock);
		if (entries.length !== 1) return;
		const writer = /^writer-([1-9]\d*)$/.exec(entries[0]);
		if (!writer) return;
		const pid = Number(writer[1]);
		try {
			process.kill(pid, 0); // Check for a live process without sending a signal.
			return;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") return;
		}
		// Remove only the dead writer's marker. A new writer may already own the lock.
		await fs.unlink(path.join(lock, entries[0]));
		await fs.rmdir(lock);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
	}
}

// Only the lock holder writes this task. Readers see either the old file or the new one.
export async function writeStatusAtomic(task: Task) {
	const filePath = statusPath(task.id);
	const temporary = `${filePath}.${process.pid}.tmp`;
	try {
		await fs.writeFile(temporary, JSON.stringify(task));
		// A Windows reader may briefly prevent replacement. Keep the task lock
		// and retry only the rename so a bump cannot be applied twice.
		for (let attempt = 0; ; attempt++) {
			try {
				await fs.rename(temporary, filePath);
				return;
			} catch (error) {
				const code = (error as NodeJS.ErrnoException).code;
				if (process.platform !== "win32" || attempt >= 4 ||
					(code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw error;
				await new Promise(resolve => setTimeout(resolve, 10 * 2 ** attempt));
			}
		}
	} catch (error) {
		await fs.rm(temporary, { force: true }).catch(() => {});
		throw new Error(`cannot write status file ${filePath}: ${String(error).slice(0, 160)}`);
	}
}
