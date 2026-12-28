import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import register, { NOTE, isEmptyOutput, shouldWarn } from "../stderr-guard";

describe("shouldWarn", () => {
	it("flags read-only inspection commands that discard stderr", () => {
		for (const cmd of [
			"ls ~/.agents/skills/ 2>/dev/null",
			"cat a 2>&- | wc -l",
			"rg foo . 2>/dev/null | head",
			"cd /tmp && stat f 2>/dev/null; echo done",
			"VAR=1 sudo find . -name x 2>/dev/null",
			"for d in */; do ls $d 2>/dev/null; done",
			"if [ -e x ] 2>/dev/null; then echo y; fi",
			"{ stat a 2>/dev/null; }",
			"( cd x && rg y . 2>/dev/null )",
			"! test -f x 2>/dev/null || echo missing",
			"[ -e x ] 2>/dev/null && echo yes",
			"git rev-parse abc 2>/dev/null",
			"/usr/bin/ls a 2>/dev/null",
		]) {
			expect(shouldWarn(cmd), cmd).toBe(true);
		}
	});

	it("recognizes Windows executable names only on Windows", () => {
		for (const cmd of [
			"git.exe status 2>/dev/null",
			"rg.EXE term . 2>&-",
			"ls.exe missing 2>/dev/null",
			'"/c/Program Files/Git/bin/git.exe" -C "D:/my repo" log 2>/dev/null',
			"cd project && 'C:\\Program Files\\Git\\usr\\bin\\stat.exe' file 2>/dev/null",
		]) {
			expect(shouldWarn(cmd, "win32"), cmd).toBe(true);
			expect(shouldWarn(cmd, "linux"), cmd).toBe(false);
			expect(shouldWarn(cmd), cmd).toBe(process.platform === "win32");
		}
		for (const cmd of ["git.exe commit 2>/dev/null", 'echo "a & ls.exe" 2>/dev/null', "echo git.exe status 2>/dev/null",
			"ls.exe a 2>&1", "git.exe.exe status 2>&-", "rg.exe foo 2>nul"]) {
			expect(shouldWarn(cmd, "win32"), cmd).toBe(false);
		}
	});

	it("leaves other commands alone", () => {
		for (const cmd of [
			"ls -la x 2>&1",
			"ls -la",
			"echo hi 2>/dev/null",
			"npm test 2>/dev/null",
			"python3 script.py 2>/dev/null",
			"git commit -m x 2>/dev/null",
		]) {
			expect(shouldWarn(cmd), cmd).toBe(false);
		}
	});

	it("requires the redirect on the inspection segment itself", () => {
		for (const cmd of [
			"ls a; echo done 2>/dev/null",
			"kill 1 2>/dev/null; ps aux | grep foo",
			"tail -5 log; ps aux 2>/dev/null",
			"git status; echo x 2>&-",
		]) {
			expect(shouldWarn(cmd), cmd).toBe(false);
		}
		expect(shouldWarn("ls a; echo done 2>/dev/null; stat b 2>&-")).toBe(true);
	});

	it("joins backslash-newline continuations before splitting", () => {
		expect(shouldWarn("ls -la x \\\n  2>/dev/null")).toBe(true);
		expect(shouldWarn("stat f \\\r\n  2>&-")).toBe(true);
		expect(shouldWarn("ls a \\\n  echo hi")).toBe(false);
	});

	it("note names the redirect and the fix", () => {
		expect(NOTE).toContain("2>/dev/null");
		expect(NOTE).toContain("readlink -f");
	});
});

describe("tool_result handler", () => {
	type Hook = (event: object) => Promise<unknown>;
	function handler() {
		const hooks: Record<string, Hook> = {};
		register({ on(name: string, hook: Hook) { hooks[name] = hook; } } as unknown as ExtensionAPI);
		return hooks.tool_result;
	}
	const empty = {
		toolName: "bash",
		input: { command: "ls missing 2>/dev/null" },
		content: [{ type: "text", text: "(no output)" }],
		structuredContent: { output: "", truncated: false, exit_code: 0, wall_time_seconds: 0.1 },
	};

	it("annotates only empty bash results", async () => {
		const run = handler();
		expect(await run({ ...empty, toolName: "read" })).toBeUndefined();
		expect(await run({ ...empty, content: [{ type: "text", text: "file" }],
			structuredContent: { output: "file\n", truncated: false, exit_code: 0, wall_time_seconds: 0.1 } })).toBeUndefined();
		expect(await run(empty)).toEqual({
			content: [{ type: "text", text: "(no output)" }, { type: "text", text: NOTE }],
			structuredContent: { output: NOTE, truncated: false, exit_code: 0, wall_time_seconds: 0.1 },
		});
	});

	it("falls back to empty text and stays idempotent", async () => {
		const run = handler();
		expect(await run({ toolName: "bash", input: { command: "stat f 2>&-" },
			content: [{ type: "text", text: "(no output)" }] })).toEqual({
			content: [{ type: "text", text: "(no output)" }, { type: "text", text: NOTE }],
			structuredContent: undefined,
		});
		expect(await run({ ...empty, content: [{ type: "text", text: "(no output)" }, { type: "text", text: NOTE }] })).toBeUndefined();
	});

	it("honors PI_STDERR_GUARD=off", () => {
		vi.stubEnv("PI_STDERR_GUARD", "off");
		try {
			const hooks: Record<string, unknown> = {};
			register({ on(name: string, hook: unknown) { hooks[name] = hook; } } as unknown as ExtensionAPI);
			expect(hooks.tool_result).toBeUndefined();
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

describe("isEmptyOutput", () => {
	it("uses structuredContent.output when present", () => {
		expect(isEmptyOutput([], { output: "" })).toBe(true);
		expect(isEmptyOutput([{ type: "text", text: "(no output)" }], { output: "" })).toBe(true);
		expect(isEmptyOutput([{ type: "text", text: "hello" }], { output: "hello\n" })).toBe(false);
		expect(isEmptyOutput([{ type: "text", text: "(no output)" }], { output: "(no output)\n" })).toBe(false);
	});

	it("falls back to the tool text without structuredContent", () => {
		expect(isEmptyOutput([{ type: "text", text: "(no output)" }])).toBe(true);
		expect(isEmptyOutput([{ type: "text", text: "(no output)\n\nCommand exited with code 2" }])).toBe(true);
		expect(isEmptyOutput([{ type: "text", text: "hello" }])).toBe(false);
		expect(isEmptyOutput([{ type: "text", text: "Command timed out after 5 seconds" }])).toBe(false);
		expect(isEmptyOutput([], undefined)).toBe(false);
		expect(isEmptyOutput(undefined, {})).toBe(false);
	});
});
