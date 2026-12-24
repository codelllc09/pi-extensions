import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import register from "../write-guard";

let cwd: string;
const file = "记录 1.md";

beforeEach(() => {
	vi.stubEnv("PI_WRITE_GUARD", "on");
	cwd = mkdtempSync(join(tmpdir(), "write-guard-"));
	writeFileSync(join(cwd, file), "existing content");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(cwd, { recursive: true, force: true });
});

async function instance() {
	type Hook = (event: object, ctx: { cwd: string }) => Promise<unknown>;
	const hooks: Record<string, Hook> = {};
	await register({ on(name: string, hook: Hook) { hooks[name] = hook; } } as unknown as ExtensionAPI);
	async function call(toolName: string, path = file, toolCallId = "call_0") {
		const event = { toolCallId, toolName, input: { path } };
		expect(await hooks.tool_call(event, { cwd })).toBeUndefined();
		return event;
	}
	function finish(event: Awaited<ReturnType<typeof call>>, isError = false) {
		return hooks.tool_result({ ...event, isError }, { cwd });
	}
	return {
		start: () => hooks.session_start({}, { cwd }),
		gate: (path = file) => hooks.tool_call({ toolName: "write", input: { path } }, { cwd }),
		stop: () => hooks.session_shutdown({}, { cwd }),
		call, finish,
		read: async (path = file) => finish(await call("read", path)),
		result: async (toolName: string, path = file, isError = false) =>
			finish(await call(toolName, path), isError),
	};
}

it("guards the same file across pi path spellings", async () => {
	const session = await instance();
	await session.start();
	const absolute = join(cwd, file);
	const variants = [absolute, pathToFileURL(absolute).href, cwd + "/./" + file];
	if (process.platform === "win32") {
		const slash = absolute.replaceAll("\\", "/");
		const drive = "/" + slash[0].toLowerCase() + slash.slice(2);
		variants.push(slash, drive, "/mnt" + drive, "/cygdrive" + drive);
	}
	for (const name of variants) expect(await session.gate(name), name).toMatchObject({ block: true });
	await session.read();
	for (const name of variants) expect(await session.gate(name), name).toBeUndefined();
});

it("keeps literal names distinct on Pi 1.11", async () => {
	for (const name of ["@" + file, file.replace(" ", "\u00a0")]) {
		writeFileSync(join(cwd, name), "separate content");
		for (const version of ["1.10.0", "1.11.0"]) {
			vi.doMock("@earendil-works/pi-coding-agent", () => ({ VERSION: version }));
			try {
				const session = await instance();
				await session.start();
				expect(await session.gate(name)).toMatchObject({ block: true });
				await session.read();
				if (version === "1.10.0") expect(await session.gate(name)).toBeUndefined();
				else expect(await session.gate(name)).toMatchObject({ block: true });
				await session.read(name);
				expect(await session.gate(name)).toBeUndefined();
			} finally {
				vi.doUnmock("@earendil-works/pi-coding-agent");
			}
		}
	}
});

it("checks the path the installed Pi write tool actually creates", async () => {
	const { createWriteTool } = await import("@earendil-works/pi-coding-agent");
	const write = createWriteTool(cwd);
	const session = await instance();
	const inputs = [" leading.md", "@at.md", "unicode\u00a0space.md", pathToFileURL(join(cwd, "file #1.md")).href];
	if (process.platform !== "win32") inputs.push("trailing.md ");
	for (const path of inputs) {
		await session.start();
		await write.execute("create", { path, content: "previous data" });
		expect(await session.gate(path), path).toMatchObject({ block: true });
		await session.read(path);
		expect(await session.gate(path), path).toBeUndefined();
	}
});

it("uses the file system's casing on Windows and keeps distinct Linux paths", async () => {
	const session = await instance();
	await session.start();
	const mixed = "ReadMe.md";
	const lower = "readme.md";
	writeFileSync(join(cwd, mixed), "sample");
	if (process.platform !== "win32") writeFileSync(join(cwd, lower), "another file");
	await session.read(mixed);
	if (process.platform === "win32") expect(await session.gate(lower)).toBeUndefined();
	else expect(await session.gate(lower)).toMatchObject({ block: true });
});

it("keeps reads private when two sessions start and restart in one process", async () => {
	const a = await instance(), b = await instance();
	await a.start();
	await b.start();
	await a.result("read");
	expect(await a.gate()).toBeUndefined();
	expect(await b.gate()).toMatchObject({ block: true });
	await b.start();
	expect(await a.gate()).toBeUndefined();
	await b.result("edit");
	await a.stop();
	await a.result("read");
	expect(await a.gate()).toMatchObject({ block: true });
	expect(await b.gate()).toBeUndefined();
	await a.start();
	expect(await a.gate()).toMatchObject({ block: true });
	expect(await b.gate()).toBeUndefined();
});

it("records successful writes and edits but ignores failed reads", async () => {
	const session = await instance();
	for (const action of ["write", "edit"]) {
		await session.start();
		await session.result("read", file, true);
		expect(await session.gate()).toMatchObject({ block: true });
		if (action === "write") writeFileSync(join(cwd, file), "");
		const event = await session.call(action);
		writeFileSync(join(cwd, file), "updated");
		await session.finish(event);
		expect(await session.gate()).toBeUndefined();
	}
});

it("ignores a result routed to the new session after a restart", async () => {
	const session = await instance();
	await session.start();
	const old = await session.call("read", file, "old");
	await session.stop();
	await session.start();
	await session.finish(old);
	expect(await session.gate()).toMatchObject({ block: true });
	await session.finish(await session.call("read", file, "new"));
	expect(await session.gate()).toBeUndefined();
});

it.each(["call_0", ""])("keeps late results separate when IDs repeat (%j)", async id => {
	const old = await instance(), current = await instance();
	const other = "other.md";
	writeFileSync(join(cwd, other), "other");
	await old.start();
	const late = await old.call("read", file, id);
	await old.stop();
	await current.start();
	const live = await current.call("read", other, id);
	await current.finish(late);
	expect(await current.gate()).toMatchObject({ block: true });
	await current.finish(live);
	expect(await current.gate(other)).toBeUndefined();
});
