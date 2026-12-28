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

it("keeps the original snapshot across parallel writes that briefly restore it", () => {
	const path = join(cwd, "one");
	writeFileSync(path, "original");
	write("one", "next");
	run.begin("a", path);
	run.begin("b", "one");
	writeFileSync(path, "original");
	run.finish("a", path);
	expect(run.summary()).toEqual([]);
	writeFileSync(path, "next");
	run.finish("b", "one");
	expect(run.summary()).toEqual([{ path: "one", counts: { added: 1, removed: 1 } }]);
});

it("keeps net counts across a second parallel batch for a new file", () => {
	write("one", "first");
	run.begin("a", "one");
	run.begin("b", "one");
	writeFileSync(join(cwd, "one"), "second");
	run.finish("a", "one");
	writeFileSync(join(cwd, "one"), "final\nversion");
	run.finish("b", "one");
	expect(run.summary()).toEqual([{ path: "one", counts: { added: 2, removed: 0 } }]);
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
	expect(lineCounts(null, "a\rb\rc\r")).toEqual({ added: 3, removed: 0 });
	expect(lineCounts(null, "\n\nlast")).toEqual({ added: 3, removed: 0 });
	expect(lineCounts("a\r\nb\r\n", "")).toEqual({ added: 0, removed: 2 });
	expect(lineCounts("a\nb\n", "a\nc\nd\n")).toEqual({ added: 2, removed: 1 });
	expect(lineCounts("a\n".repeat(3001), "x")).toBeNull();
	expect(lineCounts(undefined, "x")).toBeNull();
});

it("honors the host's change to literal tool paths in Pi 1.11", () => {
	const path = "@報表　簡報.txt";
	expect(localPath(path, cwd, process.platform, "1.10.0")).toBe(join(cwd, "報表 簡報.txt"));
	for (const version of ["1.11.0", "1.12.0"]) {
		expect(localPath(path, cwd, process.platform, version)).toBe(join(cwd, path));
	}
	expect(localPath("~", cwd)).toBe(homedir());
});

it("uses a verified edit patch spelling if the requested name was absent", () => {
	const requested = "café.txt";
	const actual = requested.normalize("NFD");
	const path = join(cwd, actual);
	writeFileSync(path, "before\n");
	run.begin("id", requested);
	writeFileSync(path, "after\n");
	run.finish("id", requested, {
		diff: "-1 before\n+1 after",
		patch: "--- " + actual + "\n+++ " + actual + "\n@@ -1,1 +1,1 @@\n-before\n+after\n",
	});
	expect(run.summary()).toEqual([{ path: actual, counts: { added: 1, removed: 1 } }]);
	expect(run.summary([path])).toEqual([]);
});

it("drops a write restored through a verified alternate spelling", () => {
	const requested = "café.txt";
	const actual = requested.normalize("NFD");
	writeFileSync(join(cwd, actual), "original");
	write(actual, "temporary");
	run.begin("id", requested);
	writeFileSync(join(cwd, actual), "original");
	run.finish("id", requested, { patch: "--- " + actual + "\n+++ " + actual + "\n" });
	expect(run.summary()).toEqual([]);
});

it("never attributes a missing target to an unrelated or mismatched patch header", () => {
	writeFileSync(join(cwd, "other.txt"), "not involved");
	for (const patch of ["--- other.txt\n+++ other.txt\n", "--- one.txt\n+++ other.txt\n", undefined]) {
		run.begin("id", "missing.txt");
		run.finish("id", "missing.txt", { diff: "+1 text", patch });
	}
	expect(run.summary()).toEqual([]);
});

it("resolves local inputs on the host and rejects invalid targets", () => {
	const path = join(cwd, "測試 file.txt");
	expect(localPath("測試 file.txt", cwd)).toBe(path);
	expect(localPath(pathToFileURL(path).href, cwd)).toBe(path);
	expect(localPath("~/test.txt", cwd)).toBe(join(homedir(), "test.txt"));
	expect(localPath("/c/a\\b", "D:\\root", "win32")).toBe("D:\\c\\a\\b");
	expect(localPath("/c/a/b", "D:\\root", "win32")).toBe("c:\\a\\b");
	expect(localPath("file:///D:/data/a%20b", "D:\\root", "win32")).toBe("D:\\data\\a b");
	expect(localPath("a\\b", "D:\\root", "win32")).toBe("D:\\root\\a\\b");
	expect(localPath("\\\\server\\share", "D:\\root", "win32")).toBeUndefined();
	for (const value of [undefined, "", "file://%", pathToFileURL(path).href + "%1B", "x\x1b[0m"]) {
		expect(localPath(value, cwd)).toBeUndefined();
	}
});
