import { describe, expect, it } from "vitest";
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
	const ctx = { cwd: "/tmp/project" } as never;
	it("expands ~ and resolves relative paths against cwd", () => {
		expect(resolvePath("~/x.md", ctx)).toMatch(/\/x\.md$/);
		expect(resolvePath("a/b.ts", ctx)).toBe("/tmp/project/a/b.ts");
		expect(resolvePath("/abs", ctx)).toBe("/abs");
	});
});
