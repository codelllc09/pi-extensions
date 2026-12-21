/** Restrict new audio directories and settings files before writing sensitive data. */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, mkdtempSync, openSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function privateDirectory(prefix: string) {
	const directory = mkdtempSync(prefix);
	try {
		if (process.platform === "win32") restrict(directory, true);
		return directory;
	} catch (error) {
		rmdirSync(directory);
		throw error;
	}
}

export function replacePrivateFile(path: string, text: string) {
	const temporary = path + "." + randomUUID();
	const fd = openSync(temporary, "wx", 0o600);
	try {
		try {
			if (process.platform === "win32") restrict(temporary, false);
			writeFileSync(fd, text);
		} finally {
			closeSync(fd);
		}
		renameSync(temporary, path);
	} catch (error) {
		rmSync(temporary, { force: true });
		throw error;
	}
}

export function windowsTool(name: string) {
	return join(process.env.SystemRoot!, "System32", name + ".exe");
}

function restrict(path: string, directory: boolean) {
	const options = { windowsHide: true, timeout: 3000, encoding: "utf8" } as const;
	const user = spawnSync(windowsTool("whoami"), ["/user", "/fo", "csv", "/nh"], options);
	const sid = user.status === 0 && user.stdout.match(/"(S-1-[\d-]+)"\s*$/)?.[1];
	const access = directory ? "(OI)(CI)F" : "F";
	if (!sid || spawnSync(windowsTool("icacls"), [
		path, "/inheritancelevel:r", "/grant:r", "*" + sid + ":" + access,
	], options).status !== 0) {
		throw new Error("Cannot restrict audio data access to the current Windows user.");
	}
}
