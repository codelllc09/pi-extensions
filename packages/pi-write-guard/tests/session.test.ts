import { mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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

it("records the spelling opened by the installed Pi read tool", async () => {
	const { createReadTool } = await import("@earendil-works/pi-coding-agent");
	const read = createReadTool(cwd);
	const session = await instance();
	for (const [requested, actual] of [
		["café.md", "cafe\u0301.md"],
		["d'écran.md", "d’e\u0301cran.md"],
		[pathToFileURL(join(cwd, "l'été #1.md")).href, "l’été #1.md"],
	]) {
		await session.start();
		writeFileSync(join(cwd, actual), "chosen by Pi");
		const event = await session.call("read", requested);
		const result = await read.execute("read", { path: requested });
		expect(result.content[0]).toMatchObject({ text: "chosen by Pi" });
		await session.finish(event);
		expect(await session.gate(actual)).toBeUndefined();
	}
});

it("keeps a literal name separate from fallback spellings", async () => {
	const literal = "d'été.md", curly = "d’été.md", decomposed = literal.normalize("NFD");
	for (const name of [literal, curly, decomposed]) writeFileSync(join(cwd, name), name);
	const session = await instance();
	await session.start();
	await session.read(literal);
	expect(await session.gate(literal)).toBeUndefined();
	expect(await session.gate(curly)).toMatchObject({ block: true });
	expect(await session.gate(decomposed)).toMatchObject({ block: true });
});

it("does not transfer a pending read to a file created under the requested spelling", async () => {
	const requested = "l'ami.md", actual = "l’ami.md";
	writeFileSync(join(cwd, actual), "read this");
	const session = await instance();
	const event = await session.call("read", requested);
	writeFileSync(join(cwd, requested), "created later");
	await session.finish(event);
	expect(await session.gate(requested)).toMatchObject({ block: true });
	expect(await session.gate(actual)).toMatchObject({ block: true });
});

it("keeps an in-flight read from approving a newer revision", async () => {
	const session = await instance();
	const pending = await session.call("read");
	writeFileSync(join(cwd, file), "changed during read");
	utimesSync(join(cwd, file), 10, 10);
	await session.finish(pending);
	expect(await session.gate()).toMatchObject({ block: true });
	await session.read();
	expect(await session.gate()).toBeUndefined();
});

it("blocks a restored file even after a successful fallback read", async () => {
	const requested = "l'été.md", actual = "l’été.md";
	const path = join(cwd, actual), backup = join(cwd, "backup.md");
	const { createReadTool } = await import("@earendil-works/pi-coding-agent");
	const read = createReadTool(cwd);
	const session = await instance();
	writeFileSync(backup, "restored");
	utimesSync(backup, 10, 10);
	writeFileSync(path, "first");
	await session.start();
	await session.read(requested);
	expect(await session.gate(actual)).toBeUndefined();
	const pending = await session.call("read", requested);
	const result = await read.execute("read", { path: requested });
	expect(result.content[0]).toMatchObject({ text: "first" });
	renameSync(backup, path);
	await session.finish(pending);
	expect(await session.gate(actual)).toMatchObject({ block: true });
	await session.read(requested);
	expect(await session.gate(actual)).toBeUndefined();
});

it("revokes a prior read when a change is detected during a later read", async () => {
	const session = await instance();
	const path = join(cwd, file);
	utimesSync(path, 100, 100);
	await session.read();
	const pending = await session.call("read");
	writeFileSync(path, "changed");
	utimesSync(path, 100, 100.0005);
	await session.finish(pending);
	expect(await session.gate()).toMatchObject({ block: true });
});

it("preserves a newer successful read when an older result arrives late", async () => {
	const session = await instance();
	await session.read();
	const pending = await session.call("read");
	writeFileSync(join(cwd, file), "next");
	utimesSync(join(cwd, file), 10, 10);
	await session.read();
	await session.finish(pending);
	expect(await session.gate()).toBeUndefined();
});

it("uses Pi 1.11 fallback order for read and edit, without changing write paths", async () => {
	vi.doMock("@earendil-works/pi-coding-agent", () => ({ VERSION: "1.11.0" }));
	try {
		const session = await instance();
		for (const tool of ["read", "edit"]) {
			for (const [requested, actual] of [
				["a\u00a0b.md", "a b.md"],
				["shot 9 PM.png", "shot 9\u202fPM.png"],
				["d'été.md", "d'e\u0301te\u0301.md"],
			]) {
				await session.start();
				writeFileSync(join(cwd, actual), "actual");
				writeFileSync(join(cwd, "d’été.md"), "other candidate");
				await session.result(tool, requested);
				expect(await session.gate(actual)).toBeUndefined();
				expect(await session.gate("d’été.md")).toMatchObject({ block: true });
				// A write to a new spelling must still create a new file.
				expect(await session.gate(requested)).toBeUndefined();
			}
		}
	} finally {
		vi.doUnmock("@earendil-works/pi-coding-agent");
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
