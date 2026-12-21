#!/usr/bin/env node
// Run the Python CLI tests with the interpreter name available on each platform.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const python = process.platform === "win32" ? "python" : "python3";
const testFile = fileURLToPath(new URL("./test_task_status.py", import.meta.url));
const result = spawnSync(python, ["-B", testFile], { stdio: "inherit" });
if (result.error) {
	console.error(`Failed to run ${python}: ${result.error.message}`);
	process.exit(1);
}
process.exit(result.status ?? 1);
