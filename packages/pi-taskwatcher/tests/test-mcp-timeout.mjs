#!/usr/bin/env node
/**
 * test-mcp-timeout.mjs — §3 advisory: which MCP servers count as "no timeout".
 *
 * pi returns `{ name, config, extensionPath }` from `pi.getMcpServers()`; the
 * timeout lives in `config.timeout`. Reading a top-level `timeout` flagged
 * every extension-registered server (issue #2). Runtime ≈ 1 s.
 *
 * Run: node tests/test-mcp-timeout.mjs
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const scratch = mkdtempSync(path.join(tmpdir(), "mcp-timeout-"));
process.env.PI_TASK_STATUS_DIR = scratch;
process.env.PI_AUTOBG_DIR = scratch;

const mod = await import("../autobg.ts");
const handlers = {};
const notes = [];

// The registry pi 1.7.0+ exposes: timeout nested under config.
let servers = [];
const pi = {
	on: (ev, h) => (handlers[ev] = h),
	registerCommand: () => {},
	registerTool: () => {},
	sendUserMessage: () => {},
	getMcpServers: () => servers,
};
mod.default(pi);

const uiCtx = {
	ui: { notify: (m, k) => notes.push([m, k]), setStatus: () => {} },
	sessionManager: { getSessionId: () => "mcp-timeout-test" },
};

let pass = 0, fail = 0;
const ok = (cond, name) => {
	cond ? (pass++, console.log(`  ✓ ${name}`)) : (fail++, console.error(`  ✗ ${name}`));
};
const mcpNotes = () => notes.filter(([m]) => m.includes("MCP servers without an explicit"));

console.log("servers that DO set config.timeout");
{
	servers = [
		{ name: "slack", config: { url: "https://mcp.slack.com/mcp", timeout: 60 }, extensionPath: "/x.ts" },
		{ name: "docs", config: { command: "docs-mcp", timeout: 30 }, extensionPath: "/y.ts" },
	];
	await handlers.session_start({}, uiCtx);
	ok(mcpNotes().length === 0, "no advisory when every server has config.timeout");
}

console.log("mixed: only the server missing a timeout is named");
{
	servers = [
		{ name: "slack", config: { url: "https://mcp.slack.com/mcp", timeout: 60 }, extensionPath: "/x.ts" },
		{ name: "bare", config: { command: "bare-mcp" }, extensionPath: "/z.ts" },
	];
	await handlers.session_start({}, uiCtx);
	const n = mcpNotes();
	ok(n.length === 1, `exactly one advisory (got ${n.length})`);
	const [msg, kind] = n[0] ?? ["", ""];
	ok(kind === "info", `reported at info level (got ${kind})`);
	ok(msg.includes("bare"), "names the server without a timeout");
	ok(!msg.includes("slack"), "does not name the server that set one");
	ok(!msg.includes("wait forever"), "does not claim the call waits forever (pi defaults to 60 s)");
	ok(msg.includes("60 s"), "states pi's default instead");
}

console.log("announced once per server");
{
	await handlers.session_start({}, uiCtx);
	ok(mcpNotes().length === 1, "second session_start does not repeat the advisory");
}

pi.getMcpServers = () => { throw new Error("registry unavailable"); };
await handlers.mcp_servers_change({}, uiCtx);
ok(notes.some(([text, kind]) => kind === "warning" && text.includes("registry unavailable")),
	"a failed registry check warns the user");
await handlers.session_shutdown();
rmSync(scratch, { recursive: true, force: true });
console.log(fail === 0 ? `mcp-timeout: ${pass} passed` : `mcp-timeout: ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
