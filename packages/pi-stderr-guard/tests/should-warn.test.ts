import { describe, expect, it } from "vitest";
import { NOTE, shouldWarn } from "../stderr-guard";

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

	it("note names the redirect and the fix", () => {
		expect(NOTE).toContain("2>/dev/null");
		expect(NOTE).toContain("readlink -f");
	});
});
