// Test local image boundaries with a synthetic project and Pi's native image protocol.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, it } from "vitest";
import { localImage } from "../image.ts";

const png = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64",
);
const original = getCapabilities();
let dir: string, root: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "md-test-"));
	root = join(dir, "project");
	mkdirSync(root);
	writeFileSync(join(root, "a b.png"), png);
	setCapabilities({ ...original, images: "kitty" });
});
afterEach(() => {
	setCapabilities(original);
	rmSync(dir, { recursive: true, force: true });
});

const preview = (path: string) => localImage(root, path, 70, 48)?.rows.join("");

it("renders a relative or absolute image within the project and honors protocol support", () => {
	expect(preview("a%20b.png")).toContain("\x1b_G");
	expect(preview(join(root, "a b.png"))).toContain("\x1b_G");
	expect(localImage(root, "a%20b.png", 4, 60)).toBeUndefined();
	setCapabilities({ ...original, images: null });
	expect(preview("a%20b.png")).toBeUndefined();
});

it("rejects traversal, non-local sources, missing files and symlinks outside the project", () => {
	const outside = join(dir, "other");
	mkdirSync(outside);
	writeFileSync(join(outside, "pic.png"), png);
	symlinkSync(outside, join(root, "link"), process.platform === "win32" ? "junction" : "dir");
	for (const path of [
		join(outside, "pic.png"), "../other/pic.png", "%2E%2E/other/pic.png", "link/pic.png",
		"http://example.org/pic.png", "//example.org/pic.png", "file:///pic.png", "missing.png", "%FF.png",
	]) expect(preview(path)).toBeUndefined();
});

it("rejects invalid bytes, excessive dimensions, large files and non-raster inputs", () => {
	const enormous = Buffer.from(png);
	enormous.writeUInt32BE(12_000_001, 16);
	for (const [name, data] of [
		["tiny.png", png.subarray(0, 8)], ["huge.png", enormous], ["large.png", Buffer.alloc(3 * 1024 * 1024 + 1)],
		["invalid.png", Buffer.alloc(80)], ["source.svg", png], ["wrong.jpg", png],
	] as const) {
		writeFileSync(join(root, name), data);
		expect(preview(name)).toBeUndefined();
	}
});
