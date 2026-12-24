import { describe, expect, it } from "vitest";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { decide, resolvePath } from "../write-guard";

describe("decide", () => {
	it("passes new, missing and empty files", () => {
		expect(decide(-1, undefined, null, "f")).toBeNull();
		expect(decide(0, undefined, null, "f")).toBeNull();
	});
	it("blocks an existing non-empty file that was never read", () => {
		const v = decide(120, undefined, 1000, "f");
		expect(v?.block).toBe(true);
		expect(v?.reason).toContain("has not been read");
	});
	it("passes a fresh read", () => {
		expect(decide(120, 1000, 1000, "f")).toBeNull();
	});
	it("blocks when the file changed after the last read", () => {
		const v = decide(120, 1000, 2500, "f");
		expect(v?.block).toBe(true);
		expect(v?.reason).toContain("changed on disk");
	});
	it("tolerates sub-millisecond mtime jitter", () => {
		expect(decide(120, 1000, 1000.5, "f")).toBeNull();
	});
	it("passes when the file vanished after the read", () => {
		expect(decide(-1, 1000, null, "f")).toBeNull();
	});
});

describe("resolvePath", () => {
	const cwd = join(tmpdir(), "project");
	const ctx = { cwd } as never;
	it("expands ~ and resolves relative paths against cwd", () => {
		// The literal ~/ prefix is input syntax on both platforms.
		expect(resolvePath("~/x.md", ctx)).toBe(join(homedir(), "x.md"));
		const windows = process.platform === "win32";
		expect(resolvePath("~", ctx)).toBe(windows ? homedir() : join(cwd, "~"));
		if (process.platform === "win32") expect(resolvePath("~\\x.md", ctx)).toBe(join(homedir(), "x.md"));
		expect(resolvePath(" file.md", ctx)).toBe(join(cwd, windows ? " file.md" : "file.md"));
		expect(resolvePath(join("a", "b.ts"), ctx)).toBe(join(cwd, "a", "b.ts"));
		if (!windows) {
			expect(resolvePath("@file.md", ctx)).toBe(join(cwd, "@file.md"));
			expect(resolvePath("a\u00a0b", ctx)).toBe(join(cwd, "a\u00a0b"));
		}
		const absolute = join(tmpdir(), "outside.md");
		expect(resolvePath(absolute, ctx)).toBe(absolute);
	});
});
