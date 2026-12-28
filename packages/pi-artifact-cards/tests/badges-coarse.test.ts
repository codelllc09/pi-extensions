import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Windows can give same-size rewrites within one clock tick the same mtime/ctime.
vi.mock("node:fs", async importOriginal => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const bucket = 3_600_000_000_000n;
	const statSync = ((...args: Parameters<typeof actual.statSync>) => {
		const stat = actual.statSync(...args) as unknown as { mtimeNs?: bigint; ctimeNs?: bigint };
		if (typeof stat.mtimeNs !== "bigint") return stat;
		return new Proxy(stat, {
			get(target, prop) {
				if (prop === "mtimeNs" || prop === "ctimeNs") {
					const value = (target as Record<string, bigint>)[prop];
					return (value / bucket) * bucket;
				}
				const value = Reflect.get(target, prop, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
	}) as typeof actual.statSync;
	return { ...actual, statSync };
});

import { FileBadges } from "../badges.ts";
import type { Artifact } from "../declarations.ts";

let cwd: string;
let run: FileBadges;
beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "pi-badge-coarse-"));
	run = new FileBadges(cwd);
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function status(name: string) {
	const files: Artifact[] = [{ path: join(cwd, name), label: "" }];
	run.annotate(files);
	return files[0].status;
}

it.each([false, true])("uses content digests when timestamps collide (rejected first: %s)", first => {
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
	expect(status("doc")).toBeUndefined();
	run.begin("next", path, "write");
	writeFileSync(path, "next");
	run.confirm("next", path, "write", "next");
	run.finish("next", false, "write");
	expect(status("doc")).toBe("modified");
});
