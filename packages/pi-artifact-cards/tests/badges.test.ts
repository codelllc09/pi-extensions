import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FileBadges, localPath } from "../badges.ts";
import type { Artifact } from "../declarations.ts";

let cwd: string;
let run: FileBadges;
beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "pi-badge-"));
	run = new FileBadges(cwd);
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function status(...names: string[]) {
	const files: Artifact[] = names.map(name => ({ path: join(cwd, name), label: "" }));
	run.annotate(files);
	return files.map(f => f.status);
}

function succeed(id: string, path: string, tool: "write" | "edit" = "write") {
	run.confirm(id, path, tool);
	run.finish(id, false, tool);
}

function write(name: string, text: string, tool: "write" | "edit" = "write") {
	run.begin("id", name, tool);
	writeFileSync(join(cwd, name), text);
	succeed("id", name, tool);
}

it("distinguishes creation, overwrite, unchanged bytes and a return to the original", () => {
	writeFileSync(join(cwd, "report"), "before");
	write("report", "after!");
	write("empty", "");
	write("created", "first");
	write("created", "second", "edit");
	expect(status("report", "empty", "created", "unknown")).toEqual(["modified", "new", "new", undefined]);
	write("report", "before");
	expect(status("report")).toEqual([undefined]);
	write("report", "before");
	expect(status("report")).toEqual([undefined]);
});

it("compares binary files and does not expose snapshots in saved rows", () => {
	writeFileSync(join(cwd, "logo.png"), "\0old");
	write("logo.png", "\0new");
	const files = [{ path: join(cwd, "logo.png"), label: "Logo" }];
	run.annotate(files);
	expect(files).toEqual([{ path: join(cwd, "logo.png"), label: "Logo", status: "modified" }]);
	write("logo.png", "\0old");
	expect(status("logo.png")).toEqual([undefined]);
});

it("withholds unverified same-size rewrites when a file exceeds the read limit", () => {
	const text = "a".repeat(300000);
	for (const name of ["same", "resized"]) writeFileSync(join(cwd, name), text);
	write("new", text);
	write("same", "b".repeat(text.length));
	write("resized", text + "!");
	expect(status("new", "same", "resized")).toEqual(["new", undefined, "modified"]);
});

it("retains evidence of creation and a size change after exhausting the read budget", () => {
	write("doc", "a".repeat(17));
	writeFileSync(join(cwd, "existing"), "original");
	write("existing", "temp");
	const chunk = "a".repeat(256 * 1024 - 2);
	for (let i = 0; i < 17; i++) write("large", chunk);
	write("doc", "last");
	write("existing", "last");
	expect(status("doc", "existing")).toEqual(["new", "modified"]);
});

it("does not attribute new files to edit, missing paths or directories", () => {
	write("edited", "data", "edit");
	run.begin("a", "dir", "write");
	mkdirSync(join(cwd, "dir"));
	succeed("a", "dir");
	write("gone", "text");
	rmSync(join(cwd, "gone"));
	expect(status("edited", "dir", "gone")).toEqual([undefined, undefined, undefined]);
});

it("ignores an unobserved overwrite both between tool calls and before delivery", () => {
	write("report", "first");
	writeFileSync(join(cwd, "report"), "external change");
	expect(status("report")).toEqual([undefined]);
	write("report", "last");
	expect(status("report")).toEqual([undefined]);
});

it("resets only delivered paths before a queued follow-up", () => {
	write("first", "data");
	write("second", "data");
	run.forget([{ path: join(cwd, "first"), label: "" }]);
	expect(status("first", "second")).toEqual([undefined, "new"]);
	write("first", "last", "edit");
	expect(status("first", "second")).toEqual(["modified", "new"]);
});

it.each([false, true])("preserves the earliest successful baseline across overlapping calls (%s)", existing => {
	const path = join(cwd, "doc");
	if (existing) writeFileSync(path, "initial");
	run.begin("a", "doc", "write");
	writeFileSync(path, "first");
	run.begin("b", path, "edit");
	writeFileSync(path, "second");
	succeed("b", path, "edit");
	succeed("a", path);
	expect(status("doc")).toEqual([existing ? "modified" : "new"]);

	run.begin("c", path, "write");
	run.begin("d", "doc", "write");
	writeFileSync(path, "third");
	succeed("d", "doc");
	writeFileSync(path, "initial");
	succeed("c", path);
	expect(status("doc")).toEqual([existing ? undefined : "new"]);
});

it("keeps an observed creation when both calls begin before the file exists", () => {
	run.begin("w", "doc", "write");
	run.begin("e", "doc", "edit");
	writeFileSync(join(cwd, "doc"), "first");
	succeed("w", "doc");
	writeFileSync(join(cwd, "doc"), "second");
	succeed("e", "doc", "edit");
	expect(status("doc")).toEqual(["new"]);
});

it.each([false, true])("keeps the baseline across overlapping batches with one pending call (%s)", restore => {
	const path = join(cwd, "doc");
	if (restore) writeFileSync(path, "original");
	run.begin("a", path, "write");
	writeFileSync(path, "temp");
	run.begin("b", path, "write");
	succeed("a", path);
	writeFileSync(path, "second");
	run.begin("c", path, "write");
	writeFileSync(path, restore ? "original" : "final");
	succeed("c", path);
	succeed("b", path);
	expect(status("doc")).toEqual([restore ? undefined : "new"]);
});

it("does not take a failed call as the baseline of a concurrent success", () => {
	const path = join(cwd, "doc");
	run.begin("failed", path, "write");
	writeFileSync(path, "external");
	run.begin("success", path, "write");
	run.finish("failed", true, "write");
	writeFileSync(path, "edited");
	succeed("success", path);
	expect(status("doc")).toEqual(["modified"]);
});

it.each([false, true])("never attributes a rejected overlapping write to a successful no-op (rejected first: %s)", first => {
	const path = join(cwd, "doc");
	writeFileSync(path, "HOLD");
	run.begin("same", path, "write");
	run.begin("veto", path, "write");
	writeFileSync(path, "HOLD");
	if (!first) run.confirm("same", path, "write", "HOLD");
	writeFileSync(path, "VETO");
	run.confirm("veto", path, "write", "VETO");
	if (first) {
		run.finish("veto", true, "write");
		run.confirm("same", path, "write", "HOLD");
	}
	run.finish("same", false, "write");
	if (!first) run.finish("veto", true, "write");
	expect(status("doc")).toEqual([undefined]);
	write("doc", "next");
	expect(status("doc")).toEqual(["modified"]);
});

it.each([
	["A", "B", "A", undefined],
	[undefined, "B", "C", "new"],
	[undefined, undefined, "C", "new"],
	["A", undefined, "C", "modified"],
] as const)("preserves the original baseline when a concurrent edit finds no match (%#)", (original, intermediate, end, expected) => {
	for (const first of [false, true]) {
		const name = "out-" + first;
		const path = join(cwd, name);
		if (original) writeFileSync(path, original);
		if (intermediate) write(name, intermediate);
		run.begin("edit", path, "edit");
		run.begin("write", path, "write");
		run.confirm("edit", path, "edit");
		if (first) run.finish("edit", true, "edit");
		writeFileSync(path, end);
		succeed("write", path);
		if (!first) run.finish("edit", true, "edit");
		expect(status(name)).toEqual([expected]);
	}
});

it.each(["write", "edit"] as const)("preserves the first successful baseline across a cancelled %s", tool => {
	for (const existing of [true, false]) {
		const name = "doc-" + existing;
		const path = join(cwd, name);
		if (existing) writeFileSync(path, "A");
		write(name, "B");
		run.begin("cancelled", name, tool);
		writeFileSync(path, "cancelled");
		run.confirm("cancelled", name, tool);
		run.finish("cancelled", true, tool);
		expect(status(name)).toEqual([undefined]);
		write(name, "A");
		expect(status(name)).toEqual([existing ? undefined : "new"]);
	}
});

it("withholds a rejected write observed by two delayed edits", () => {
	const path = join(cwd, "doc");
	writeFileSync(path, "A");
	run.begin("first", path, "edit");
	run.begin("second", path, "edit");
	run.begin("veto", path, "write");
	writeFileSync(path, "B");
	writeFileSync(path, "A");
	writeFileSync(path, "VETO");
	run.confirm("veto", path, "write", "VETO");
	run.finish("veto", true, "write");
	succeed("first", path, "edit");
	succeed("second", path, "edit");
	expect(status("doc")).toEqual([undefined]);
});

it("drops missing, redirected, mismatched and rejected results without polluting the next call", () => {
	const inputs = ["no-result", "different", "wrong-tool", "failed", "stale-id"];
	for (const id of inputs) {
		run.begin(id, id, "write");
		writeFileSync(join(cwd, id), "text");
	}
	run.finish("no-result", false, "write");
	succeed("different", "another");
	succeed("wrong-tool", "wrong-tool", "edit");
	run.confirm("failed", "failed", "write");
	run.finish("failed", true, "write");
	run.begin("stale-id", undefined, "write");
	succeed("stale-id", "stale-id");
	expect(status(...inputs)).toEqual(inputs.map(() => undefined));
	for (const name of inputs) write(name, "other");
	expect(status(...inputs)).toEqual(inputs.map(() => "modified"));
});

it("does not invent a badge for an absent alternate spelling", () => {
	const requested = "café.txt", actual = requested.normalize("NFD");
	writeFileSync(join(cwd, actual), "original");
	run.begin("edit", requested, "edit");
	writeFileSync(join(cwd, actual), "modified");
	succeed("edit", requested, "edit");
	expect(status(requested, actual)).toEqual([undefined, undefined]);
});

it("honors the host's change to literal tool paths in Pi 1.11", () => {
	const path = "@報表　簡報.txt";
	expect(localPath(path, cwd, process.platform, "1.10.0")).toBe(join(cwd, "報表 簡報.txt"));
	for (const version of ["1.11.0", "1.12.0"]) {
		expect(localPath(path, cwd, process.platform, version)).toBe(join(cwd, path));
	}
	expect(localPath("~", cwd)).toBe(homedir());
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
