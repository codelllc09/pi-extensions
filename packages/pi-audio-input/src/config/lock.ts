/** Serialize the entire settings transaction across Pi instances, including the initial read. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, openSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export async function withSettingsLock(directory: string, update: () => void, signal?: AbortSignal) {
	signal?.throwIfAborted();
	if (process.platform === "win32") {
		const lock = await acquirePipe(directory, signal);
		try {
			signal?.throwIfAborted();
			update();
		} finally {
			lock.close();
		}
		return;
	}

	// flock shares the open file description with the parent until closeSync.
	const fd = openSync(directory, "r");
	try {
		const result = spawnSync("flock", ["-w", "1", "3"], { stdio: ["ignore", "ignore", "ignore", fd] });
		if (result.status !== 0) throw new Error("Cannot lock audio-input.jsonc. Check flock or retry.");
		update();
	} finally {
		closeSync(fd);
	}
}

// The first local listener owns the name. Windows releases it even after a crash.
async function acquirePipe(directory: string, signal?: AbortSignal) {
	const key = createHash("sha256").update(realpathSync.native(directory).toLowerCase()).digest("hex");
	const path = "\\\\.\\pipe\\pi-audio-input-" + key;
	const deadline = performance.now() + 1000;
	while (true) {
		signal?.throwIfAborted();
		const server = createServer(socket => socket.destroy());
		try {
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen({ path, exclusive: true }, resolve);
			});
			return server;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || performance.now() >= deadline) {
				throw new Error("Cannot lock audio-input.jsonc. Retry the save.");
			}
			await delay(25, undefined, { signal });
		}
	}
}
