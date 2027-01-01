#!/usr/bin/env node
// Run the slow integration scripts in parallel. Each script uses its own
// temporary directory and process, so they do not share mutable state.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Start the longest scripts first to keep the job wall time near the longest wait.
const scripts = [
	"test-autobg.mjs",
	"test-wake-batch.mjs",
	"test-stuck-enolog.mjs",
	"test-autobg-bash.mjs",
	"test-wake.mjs",
	"test-isolation.mjs",
	"test-extension.mjs",
	"test-mcp-timeout.mjs",
	"test-hardening.mjs",
	"test-e2e.mjs",
	"test-claims.mjs",
	"test-autobg-prompts.mjs",
	"test-defer.mjs",
];

const cwd = fileURLToPath(new URL("..", import.meta.url));
const raw = Number.parseInt(process.env.PI_TASK_SLOW_CONCURRENCY ?? "", 10);
const limit = Number.isFinite(raw) && raw > 0 ? Math.min(raw, scripts.length) : 4;
const started = Date.now();
const active = new Set();
const failures = [];
let next = 0;
let stopping = false;

for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => {
		if (stopping) return;
		stopping = true;
		for (const child of active) child.kill();
		setTimeout(() => process.exit(1), 2000).unref();
	});
}

function launch(script) {
	const childStarted = Date.now();
	const child = spawn(process.execPath, [join("tests", script)], {
		cwd,
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	active.add(child);
	const output = [];
	child.stdout.on("data", chunk => output.push(chunk));
	child.stderr.on("data", chunk => output.push(chunk));
	child.on("error", error => output.push(Buffer.from(String(error))));
	child.on("close", (code, signal) => {
		active.delete(child);
		if (stopping) {
			if (active.size === 0) process.exit(1);
			return;
		}
		const elapsed = ((Date.now() - childStarted) / 1000).toFixed(1);
		if (code === 0) {
			console.log(`✓ ${script} (${elapsed}s)`);
		} else {
			failures.push(script);
			console.error(`✗ ${script} (${elapsed}s, ${signal ?? `exit ${code}`})`);
			const text = Buffer.concat(output).toString("utf8").trimEnd();
			if (text) console.error(text.replace(/^/gm, "  "));
		}
		pump();
	});
}

function pump() {
	if (stopping) return;
	while (active.size < limit && next < scripts.length) launch(scripts[next++]);
	if (active.size === 0 && next === scripts.length) {
		const elapsed = ((Date.now() - started) / 1000).toFixed(1);
		console.log(`${scripts.length - failures.length}/${scripts.length} scripts passed in ${elapsed}s`);
		process.exitCode = failures.length > 0 ? 1 : 0;
	}
}

pump();
