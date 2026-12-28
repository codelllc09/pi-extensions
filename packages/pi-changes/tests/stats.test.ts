import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Changes, lineCounts, localPath } from "../stats.ts";

let cwd: string;
let run: Changes;
beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "pi-changes-"));
	run = new Changes(cwd);
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function write(path: string, text: string) {
	run.begin("id", path);
	writeFileSync(join(cwd, path), text);
	run.finish("id", path);
}

it("counts only net changes and drops restored and unchanged files", () => {
	writeFileSync(join(cwd, "one"), "header\noriginal\n");
	write("one", "header\ntemp\ntemp\n");
	write("one", "header\nfinal\n");
	write("two", "test");
	write("two", "new\nlines");
	expect(run.summary()).toEqual([
		{ path: "one", counts: { added: 1, removed: 1 } },
		{ path: "two", counts: { added: 2, removed: 0 } },
	]);
	write("one", "header\noriginal\n");
	write("one", "header\noriginal\n");
	expect(run.summary().map(f => f.path)).toEqual(["two"]);
});

it("tracks parallel calls by id, ignoring failed, blocked and redirected calls", () => {
	run.begin("a", "one");
	run.begin("b", "two");
	run.begin("blocked", "three");
	run.discard("blocked");
	run.finish("blocked", "three");
	writeFileSync(join(cwd, "two"), "data\n");
	run.finish("b", "two");
	run.finish("a", "different");
	expect(run.summary()).toEqual([{ path: "two", counts: { added: 1, removed: 0 } }]);
});

it("does not count two parallel writes to the same path twice", () => {
	const path = join(cwd, "one");
	writeFileSync(path, "v1");
	run.begin("a", "one");
	run.begin("b", path);
	writeFileSync(path, "v2");
	run.finish("a", "one");
	writeFileSync(path, "v3\nv4\n");
	run.finish("b", path);
	expect(run.summary()).toEqual([{ path: "one", counts: { added: 2, removed: 1 } }]);
});

it("avoids attributing another writer's intervening lines to Pi", () => {
	write("one", "first");
	writeFileSync(join(cwd, "one"), "external");
	write("one", "last");
	expect(run.summary()).toEqual([{ path: "one", counts: null }]);
});

it("distinguishes a new empty file from an unchanged file", () => {
	write("empty", "");
	expect(run.summary()).toEqual([{ path: "empty", counts: { added: 0, removed: 0 } }]);
});

it("uses Pi's edit counts for a single large edit, skips unknown counts and stores no text", () => {
	const path = join(cwd, "large");
	writeFileSync(path, "a".repeat(300000));
	run.begin("id", path);
	run.finish("id", path, { diff: "-1 before\n+1 after\n+2 more" });
	write("binary", "\0opaque");
	expect(run.summary()).toEqual([
		{ path: "large", counts: { added: 2, removed: 1 } },
		{ path: "binary", counts: null },
	]);
});

it("counts newlines and handles large rewrites conservatively", () => {
	expect(lineCounts(null, "\n\nlast")).toEqual({ added: 3, removed: 0 });
	expect(lineCounts("a\r\nb\r\n", "")).toEqual({ added: 0, removed: 2 });
	expect(lineCounts("a\nb\n", "a\nc\nd\n")).toEqual({ added: 2, removed: 1 });
	expect(lineCounts("a\n".repeat(3001), "x")).toBeNull();
	expect(lineCounts(undefined, "x")).toBeNull();
});

it("resolves local inputs on the host and rejects invalid targets", () => {
	const path = join(cwd, "測試 file.txt");
	expect(localPath("測試 file.txt", cwd)).toBe(path);
	expect(localPath(pathToFileURL(path).href, cwd)).toBe(path);
	expect(localPath("~/test.txt", cwd)).toBe(join(homedir(), "test.txt"));
	expect(localPath("/c/a/b", "D:\\root", "win32")).toBe("c:\\a\\b");
	expect(localPath("file:///D:/data/a%20b", "D:\\root", "win32")).toBe("D:\\data\\a b");
	expect(localPath("a\\b", "D:\\root", "win32")).toBe("D:\\root\\a\\b");
	expect(localPath("\\\\server\\share", "D:\\root", "win32")).toBeUndefined();
	for (const value of [undefined, "", "file://%", pathToFileURL(path).href + "%1B", "x\x1b[0m"]) {
		expect(localPath(value, cwd)).toBeUndefined();
	}
});
