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

function instance() {
	type Hook = (event: object, ctx: { cwd: string }) => Promise<unknown>;
	const hooks: Record<string, Hook> = {};
	register({ on(name: string, hook: Hook) { hooks[name] = hook; } } as unknown as ExtensionAPI);
	return {
		start: () => hooks.session_start({}, { cwd }),
		gate: (path = file) => hooks.tool_call({ toolName: "write", input: { path } }, { cwd }),
		result: (toolName: string, path = file, isError = false) =>
			hooks.tool_result({ toolName, input: { path }, isError }, { cwd }),
	};
}

it("keeps reads private when two sessions start and restart in one process", async () => {
	const a = instance(), b = instance();
	await a.start();
	await b.start();
	await a.result("read");
	expect(await a.gate()).toBeUndefined();
	expect(await b.gate()).toMatchObject({ block: true });
	await b.start();
	expect(await a.gate()).toBeUndefined();
	await a.start();
	expect(await a.gate()).toMatchObject({ block: true });
});

it("records successful writes and edits but ignores failed reads", async () => {
	const session = instance();
	for (const action of ["write", "edit"]) {
		await session.start();
		await session.result("read", file, true);
		expect(await session.gate()).toMatchObject({ block: true });
		await session.result(action);
		expect(await session.gate()).toBeUndefined();
	}
});

it("guards the same file across pi path spellings", async () => {
	const session = instance();
	await session.start();
	const absolute = join(cwd, file);
	const variants = ["@" + file, file.replace(" ", "\u00a0"), pathToFileURL(absolute).href, cwd + "/./" + file];
	if (process.platform === "win32") {
		const slash = absolute.replaceAll("\\", "/");
		const drive = "/" + slash[0].toLowerCase() + slash.slice(2);
		variants.push(slash, drive, "/mnt" + drive, "/cygdrive" + drive);
	}
	for (const name of variants) expect(await session.gate(name), name).toMatchObject({ block: true });
	await session.result("read");
	for (const name of variants) expect(await session.gate(name), name).toBeUndefined();
});
