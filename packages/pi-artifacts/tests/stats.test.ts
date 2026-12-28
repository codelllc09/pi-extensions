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

it("classifies from the first and last contents rather than the operation or line totals", () => {
	writeFileSync(join(cwd, "existing"), "");
	write("existing", "filled");
	write("created", "");
	write("created", "filled");
	write("empty", "");
	expect(run.summary().map(({ path, status }) => [path, status])).toEqual([
		["existing", "modified"], ["created", "new"], ["empty", "new"],
	]);
	expect(run.status(join(cwd, "existing"))).toBe("modified");
	expect(run.status(join(cwd, "created"))).toBe("new");
	expect(run.status(join(cwd, "untouched"))).toBeUndefined();
	write("existing", "");
	expect(run.status(join(cwd, "existing"))).toBeUndefined();
	expect(run.summary().map(file => file.path)).toEqual(["created", "empty"]);
});

it("keeps presence and byte evidence even when line counts are unavailable", () => {
	writeFileSync(join(cwd, "same"), "a".repeat(300000));
	writeFileSync(join(cwd, "resized"), "a".repeat(300000));
	writeFileSync(join(cwd, "binary"), "\0original");
	write("new", "b".repeat(300000));
	write("same", "b".repeat(300000));
	write("resized", "b".repeat(300001));
	write("binary", "\0modified");
	expect(run.summary().map(file => [file.path, file.status, file.counts])).toEqual([
		["new", "new", null], ["same", undefined, null], ["resized", "modified", null], ["binary", "modified", null],
	]);
	write("binary", "\0original");
	expect(run.status(join(cwd, "binary"))).toBeUndefined();
	expect(run.summary().some(file => file.path === "binary")).toBe(false);
});

it("never infers new from an edit or a target that disappeared", () => {
	run.begin("a", "edited");
	writeFileSync(join(cwd, "edited"), "data");
	run.finish("a", "edited", undefined, "edit");
	expect(run.status(join(cwd, "edited"))).toBeUndefined();
	const missing = join(cwd, "missing");
	writeFileSync(missing, "data");
	run.begin("b", missing);
	rmSync(missing);
	run.finish("b", missing);
	expect(run.status(missing)).toBeUndefined();
});

it.each([false, true])("keeps the baseline when an overlapping edit finishes first (%s)", existing => {
	const path = join(cwd, "doc");
	if (existing) writeFileSync(path, "prior\n");
	run.begin("w", path);
	writeFileSync(path, "first\n");
	run.begin("e", path);
	writeFileSync(path, "second\nthird\n");
	run.finish("e", path, { diff: "-1 first\n+1 second\n+2 third" }, "edit");
	run.finish("w", path);
	expect(run.summary()).toEqual([{
		path: "doc", status: existing ? "modified" : "new", counts: { added: 2, removed: existing ? 1 : 0 },
	}]);
});

it("keeps a confirmed creation when write and edit both start before the file exists", () => {
	const path = join(cwd, "doc");
	run.begin("w", path);
	run.begin("e", path);
	writeFileSync(path, "first\n");
	run.finish("w", path);
	writeFileSync(path, "second\nthird\n");
	run.finish("e", path, { diff: "-1 first\n+1 second\n+2 third" }, "edit");
	expect(run.summary()).toEqual([{ path: "doc", status: "new", counts: { added: 2, removed: 0 } }]);
});

it.each([false, true])("keeps a saved baseline across a later out-of-order batch (%s)", existing => {
	const path = join(cwd, "doc");
	if (existing) writeFileSync(path, "prior\n");
	write("doc", "temp\n");
	run.begin("b", path);
	writeFileSync(path, "second\n");
	run.begin("c", path);
	writeFileSync(path, "final\nsecond\n");
	run.finish("c", path);
	run.finish("b", path);
	expect(run.summary()).toEqual([{
		path: "doc", status: existing ? "modified" : "new", counts: { added: 2, removed: existing ? 1 : 0 },
	}]);
});

it.each([false, true])("keeps the earliest successful observation through overlapping batches (%s)", restore => {
	const path = join(cwd, "doc");
	if (restore) writeFileSync(path, "original");
	run.begin("a", path);
	writeFileSync(path, "temp");
	run.begin("b", path);
	run.finish("a", path);
	writeFileSync(path, "second");
	run.begin("c", path);
	writeFileSync(path, restore ? "original" : "final\nsecond\n");
	run.finish("c", path);
	run.finish("b", path);
	expect(run.summary()).toEqual(restore ? [] : [{ path: "doc", status: "new", counts: { added: 2, removed: 0 } }]);
});

it("releases failed observations without marking the next write as a creation", () => {
	const path = join(cwd, "doc");
	run.begin("failed", path);
	writeFileSync(path, "external");
	run.begin("success", path);
	run.discard("failed");
	writeFileSync(path, "edited");
	run.finish("success", path);
	expect(run.summary()).toEqual([{ path: "doc", status: "modified", counts: { added: 1, removed: 1 } }]);
});

it("keeps the original presence when the read budget runs out between writes", () => {
	// The first three observations cost 32 bytes. Each of the next 32 costs 256 KiB minus one.
	write("doc", "a".repeat(17));
	writeFileSync(join(cwd, "existing"), "original");
	write("existing", "temp");
	const chunk = "a".repeat(256 * 1024 - 2);
	for (let i = 0; i < 17; i++) write("large", chunk);
	write("doc", "last");
	write("existing", "last");
	expect(run.status(join(cwd, "doc"))).toBe("new");
	expect(run.status(join(cwd, "existing"))).toBe("modified");
	expect(run.summary().find(file => file.path === "doc")?.counts).toBeNull();
});

it("counts only net changes and drops restored and unchanged files", () => {
	writeFileSync(join(cwd, "one"), "header\noriginal\n");
	write("one", "header\ntemp\ntemp\n");
	write("one", "header\nfinal\n");
	write("two", "test");
	write("two", "new\nlines");
	expect(run.summary()).toEqual([
		{ path: "one", status: "modified", counts: { added: 1, removed: 1 } },
		{ path: "two", status: "new", counts: { added: 2, removed: 0 } },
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
	expect(run.summary()).toEqual([{ path: "two", status: "new", counts: { added: 1, removed: 0 } }]);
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
	expect(run.summary()).toEqual([{ path: "one", status: "modified", counts: { added: 2, removed: 1 } }]);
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
	expect(run.summary()).toEqual([{ path: "one", status: "modified", counts: { added: 1, removed: 1 } }]);
});

it("keeps net counts across a second parallel batch for a new file", () => {
	write("one", "first");
	run.begin("a", "one");
	run.begin("b", "one");
	writeFileSync(join(cwd, "one"), "second");
	run.finish("a", "one");
	writeFileSync(join(cwd, "one"), "final\nversion");
	run.finish("b", "one");
	expect(run.summary()).toEqual([{ path: "one", status: "new", counts: { added: 2, removed: 0 } }]);
});

it("avoids attributing another writer's intervening lines to Pi", () => {
	write("one", "first");
	writeFileSync(join(cwd, "one"), "external");
	write("one", "last");
	expect(run.summary()).toEqual([{ path: "one", counts: null }]);
});

it("distinguishes a new empty file from an unchanged file", () => {
	write("empty", "");
	expect(run.summary()).toEqual([{ path: "empty", status: "new", counts: { added: 0, removed: 0 } }]);
});

it("uses Pi's edit counts for a single large edit, skips unknown counts and stores no text", () => {
	const path = join(cwd, "large");
	writeFileSync(path, "a".repeat(300000));
	run.begin("id", path);
	run.finish("id", path, { diff: "-1 before\n+1 after\n+2 more" });
	write("binary", "\0opaque");
	expect(run.summary()).toEqual([
		{ path: "large", status: "modified", counts: { added: 2, removed: 1 } },
		{ path: "binary", status: "new", counts: null },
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
