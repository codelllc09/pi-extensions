import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { localPath, parseReply, readFiles } from "../declarations.ts";

const path = join(tmpdir(), "交付 (1) #1.mp4");
const marker = ':artifact[錄影]{path="' + path + '"}';

describe("output declarations", () => {
	it("accepts the last group and preserves earlier examples", () => {
		const body = "Intro\n\n" + marker + "\n\nMore text";
		expect(parseReply(body + "\n\n" + marker + '\n\n:artifact{path="~/example.gif"}\n')).toEqual({
			body,
			files: [{ path, label: "錄影" }, { path: join(homedir(), "example.gif"), label: "" }],
		});
		expect(parseReply("Done\r\n" + marker).body).toBe("Done");
	});

	it("keeps prose after a declaration, even when streaming", () => {
		const body = "生成完成。\n\n" + marker + "\n\n補充說明。\n第二行。";
		for (const streaming of [false, true]) {
			expect(parseReply(body, streaming)).toEqual({
				body: "生成完成。\n\n補充說明。\n第二行。",
				files: [{ path, label: "錄影" }],
			});
		}
		expect(parseReply(marker + "\r\nNote").body).toBe("Note");
		expect(parseReply("Done\n" + marker + "\nNote").body).toBe("Done\nNote");
	});

	it("ignores declarations inside fenced examples following real files", () => {
		const example = "~~~md\n:artifact{path=\"~/example.gif\"}\n~~~";
		const text = marker + "\n\nExample\n" + example;
		expect(parseReply(text)).toEqual({ body: "Example\n" + example, files: [{ path, label: "錄影" }] });
		expect(parseReply(example + "\n\nNote").files).toEqual([]);
	});

	it.each([
		path, "[file](" + path + ")", "`" + path + "`", "Example " + marker, "> " + marker,
		"    " + marker, "~~~md\n" + marker, "```\n" + marker + "\n```",
		"````\n```\n" + marker, marker.slice(0, -1), marker + " extra",
		marker.replace("錄影", "\x1b[31m"), marker.replace(path, "https://example.org/x"),
	])("leaves non-deliverables untouched (%#)", text => {
		expect(parseReply(text)).toEqual({ body: text, files: [] });
	});

	it("hides partial trailing declarations only while streaming", () => {
		const draft = "Done\n" + marker + "\n" + marker.slice(0, -4);
		expect(parseReply(draft, true).body).toBe("Done");
		expect(parseReply(draft).body).toBe(draft);
		expect(parseReply("~~~\n" + draft, true).body).toBe("~~~\n" + draft);
	});

	it("allows a declaration after a complete code example", () => {
		expect(parseReply("~~~md\n" + marker + "\n~~~\n" + marker).files).toHaveLength(1);
	});

	it("normalizes local paths without accepting URLs, relative paths or Windows shares", () => {
		expect(localPath(path)).toBe(resolve(path));
		expect(localPath("D:/project/../文件/a.txt", "win32")).toBe("D:\\文件\\a.txt");
		for (const value of ["C:foo", "/foo", "//host/share/file", "\\\\host\\share", "C:\\x:stream"]) {
			expect(localPath(value, "win32")).toBeUndefined();
		}
		for (const value of ["../file", "file:///a", "//server/share", "/x\x07", "/x\u202ey"]) {
			expect(localPath(value, "linux")).toBeUndefined();
		}
	});

	it("deduplicates and validates replayed entries", () => {
		const file = { label: "first", path };
		expect(readFiles([null, {}, file, { ...file, label: "duplicate" },
			{ path, label: "\x1b" }, { label: "", path: "bad" }])).toEqual([file]);
		expect(readFiles(null)).toEqual([]);
	});
});
