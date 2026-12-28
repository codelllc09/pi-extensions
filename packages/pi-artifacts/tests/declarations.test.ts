import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { localPath, parseReply, pathKey, readFiles } from "../declarations.ts";

const path = join(tmpdir(), "交付 (1) #1.mp4");
const marker = ':artifact[錄影]{path="' + path + '"}';

describe("output declarations", () => {
	it("accepts the last group and preserves earlier examples", () => {
		const body = "Intro\n\n" + marker + "\n\nMore text";
		expect(parseReply(body + "\n\n" + marker + '\n\n:artifact{path="~/example.gif"}\n')).toEqual({
			body,
			files: [{ path, label: "錄影" }, { path: "~/example.gif", label: "" }],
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
		expect(parseReply(draft).body).toBe("Done\n" + marker.slice(0, -4));
		expect(parseReply("~~~\n" + draft, true).body).toBe("~~~\n" + draft);
	});

	it("keeps valid files around malformed declarations without hiding the malformed lines", () => {
		const bad = ':artifact{path="relative"}';
		const other = marker.replace("交付", "另一份");
		for (const group of [[bad, marker, other], [marker, bad, other], [marker, other, bad]]) {
			const parsed = parseReply(["Intro", "", ...group, "", "Note"].join("\n"));
			expect(parsed.files.map(file => file.path)).toEqual([path, path.replace("交付", "另一份")]);
			expect(parsed.body).toBe("Intro\n\n" + bad + "\n\nNote");
		}
	});

	it("places recovered links once between the original paragraphs and outside code examples", () => {
		const example = "~~~md\n" + marker + "\n~~~";
		const bad = ':artifact{path="relative"}';
		const links = "- [First](first)\n- [Second](second)";
		const other = marker.replace("交付", "另一份");
		const raw = [example, "", "Ready", marker, bad, other, "", "Closing note", "", example].join("\n");
		const result = parseReply(raw, false, files => {
			expect(files.map(file => file.path)).toEqual([path, path.replace("交付", "另一份")]);
			return links;
		});
		expect(result.body).toBe([example, "", "Ready", "", links, "", bad, "", "Closing note", "", example].join("\n"));
		expect(parseReply(raw, false, () => "")).toEqual(parseReply(raw));
	});

	it("ignores code and list examples, even when followed by another paragraph", () => {
		for (const example of [
			"Inline \x60\n" + marker + "\n\x60 example", "<pre>\n" + marker + "\n</pre>",
			"**Inline `\n" + marker + "\n` example**",
			"<!--\n" + marker + "\n-->", "- Example\n  " + marker, "> Example\n> " + marker,
		]) {
			const text = example + "\n\nComment";
			expect(parseReply(text)).toEqual({ body: text, files: [] });
			expect(parseReply(marker + "\n\n" + text)).toEqual({ body: text, files: [{ path, label: "錄影" }] });
		}
	});

	it("keeps standalone declarations next to Markdown blocks", () => {
		for (const pre of ["> Done", "- One\n- Two", "| A | B |\n|---|---|\n| 1 | 2 |"]) {
			expect(parseReply(pre + "\n" + marker).body).toBe(pre);
		}
		expect(parseReply(marker + "\n---\nNote").files).toHaveLength(1);
	});

	it("accepts lightly indented standalone declarations and keeps code indentation", () => {
		for (const spaces of [1, 2, 3]) {
			const text = "Done\n\n" + " ".repeat(spaces) + marker + "\n\nNote";
			expect(parseReply(text).body).toBe("Done\n\nNote");
		}
		const example = "Done\n\n    " + marker;
		expect(parseReply(example).body).toBe(example);
	});

	it("hides every streamed prefix without hiding finished prose", () => {
		for (let n = 1; n < marker.length; n++) {
			const input = "Done\n\n" + marker.slice(0, n);
			expect(parseReply(input, true).body).toBe("Done");
			expect(parseReply(input).body).toBe(input);
		}
		expect(parseReply("Done\n:artwork", true).body).toBe("Done\n:artwork");
	});

	it("keeps identical code and delivery lines distinct within one paragraph", () => {
		const example = "Example \x60\n" + marker + "\n\x60 done";
		expect(parseReply(example + "\n" + marker)).toEqual({ body: example, files: [{ path, label: "錄影" }] });
	});

	it("keeps previous declarations hidden during an unrelated streaming prefix", () => {
		const draft = "Done\n\n" + marker + "\n\nNote\n\n:art";
		expect(parseReply(draft, true).body).toBe("Done\n\nNote");
		expect(parseReply(draft + "work", true).body).toBe("Done\n\nNote\n\n:artwork");
		expect(parseReply("Note\r" + marker).files).toHaveLength(1);
	});

	it("allows a declaration after a complete code example", () => {
		expect(parseReply("~~~md\n" + marker + "\n~~~\n" + marker).files).toHaveLength(1);
	});

	it("normalizes local paths without accepting URLs, relative paths or Windows shares", () => {
		expect(localPath(path)).toBe(resolve(path));
		expect(localPath("~/example.gif")).toBe(join(homedir(), "example.gif"));
		expect(localPath("D:/project/../文件/a.txt", "win32")).toBe("D:\\文件\\a.txt");
		for (const value of ["C:foo", "/foo", "//host/share/file", "\\\\host\\share", "C:\\x:stream"]) {
			expect(localPath(value, "win32")).toBeUndefined();
		}
		for (const value of ["../file", "file:///a", "//server/share", "/x\x07", "/x\u202ey"]) {
			expect(localPath(value, "linux")).toBeUndefined();
		}
	});

	it("matches directory names case-insensitively only on Windows", () => {
		expect(pathKey("D:\\Reports", "win32")).toBe(pathKey("d:\\reports", "win32"));
		expect(pathKey("Reports", "linux")).not.toBe(pathKey("reports", "linux"));
	});

	it("deduplicates and validates replayed entries", () => {
		const file = { label: "first", path };
		expect(readFiles([null, {}, file, { ...file, label: "duplicate" },
			{ path, label: "\x1b" }, { label: "", path: "bad" }])).toEqual([file]);
		expect(readFiles(null)).toEqual([]);
	});
});
