import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { localPath, parseReply, pathKey, readFiles } from "../declarations.ts";

const path = join(tmpdir(), "交付 (1) #1.mp4");
const marker = ':artifact[錄影]{path="' + path + '"}';
const link = ":artifact[錄影](" + path + ")";

describe("output declarations", () => {
	it("collects explicit links and quoted paths in order, leaving ordinary Markdown alone", () => {
		const image = "~/examples/cover.png";
		const ordinary = "[参考](" + image + ")\n![插图](" + image + ")";
		const reply = [ordinary, ":artifact[封面](" + image + ")", marker, link, "Done"].join("\n");
		for (const streaming of [false, true]) {
			const parsed = parseReply(reply, streaming);
			expect(parsed.body).toBe(ordinary + "\nDone");
			expect(parsed.files).toEqual([
				{ label: "封面", path: image },
				{ label: "錄影", path },
				{ label: "錄影", path },
			]);
			expect(readFiles(parsed.files)).toEqual([
				{ label: "封面", path: join(homedir(), "examples", "cover.png") },
				{ label: "錄影", path },
			]);
		}
	});

	it("keeps nested brackets in labels and balanced parentheses in literal paths", () => {
		const nested = join(tmpdir(), "图片 [封面](终稿 (2)) #1%20.png");
		const label = "封面 [第二版 [彩色]]";
		const line = ":artifact[" + label + "](" + nested + ")";
		expect(parseReply(line)).toEqual({ body: "", files: [{ label, path: nested }] });
		for (let n = 1; n < line.length; n++) {
			const partial = "Done\n\n" + line.slice(0, n);
			expect(parseReply(partial, true)).toEqual({ body: "Done", files: [] });
			expect(parseReply(partial)).toEqual({ body: partial, files: [] });
		}
	});

	it("does not turn examples, nonlocal targets or joined links into files", () => {
		for (const line of [
			"See " + link, "- " + link, "> " + link, "    " + link, "`" + link + "`",
			"~~~md\n" + link + "\n~~~", "[Example\n" + link + "\n](./demo.md)",
			":artifact(" + path + ")", ":artifact[broken]](" + path + ")", ":artifact[broken](" + path + "))",
			":artifact[x](relative.png)", ":artifact[x](https://example.org/a)", ":artifact[x](//host/share/a)",
			":artifact[x](file:///example)", ":artifact[x]()", link + " after", link + " " + link,
			link + " [ordinary](" + path + ")", link.replace("錄影", "\x1b[31m"),
		]) {
			expect(parseReply(line), line).toEqual({ body: line, files: [] });
			const result = parseReply([link, "", line, "", marker].join("\n"));
			expect(result.body, line).toBe(line);
			expect(result.files, line).toHaveLength(2);
		}
	});

	it("collects all ten standalone declarations between paragraphs without exposing markup", () => {
		const files = Array.from({ length: 10 }, (_, i) => ({ path: join(tmpdir(), "file-" + i + ".md"), label: "文档 " + i }));
		const sections = files.map(({ label, path }) => "说明 " + label + '\n\n:artifact[' + label + ']{path="' + path + '"}');
		const reply = [...sections, "完毕"].join("\n\n");
		for (const streaming of [false, true]) {
			const parsed = parseReply(reply, streaming);
			expect(parsed.files).toEqual(files);
			expect(parsed.body).toBe([...files.map(f => "说明 " + f.label), "完毕"].join("\n\n"));
		}
		for (let n = 1; n <= sections.length; n++) {
			const prefix = sections.slice(0, n).join("\n\n") + "\n\n后续说明\n\n:art";
			expect(parseReply(prefix, true).body).not.toContain(":art");
		}
		expect(parseReply("Done\r\n" + marker).body).toBe("Done");
	});

	it("round-trips interleaved files across Markdown contexts, line endings and stream boundaries", () => {
		const contexts = [
			"说明文字", "## 下载结果", "> - 说明\n> - 备注", "1. One\n2. Two", "<img src='demo.png'>",
			"1. 说明\n    <br />", "| Name | Value |\n| --- | --- |\n| A | B |",
			"- 示例\n  ~~~md\n" + marker + "\n  ~~~", "See \x60\n" + marker + "\n\x60 here",
			"<pre>\n" + marker + "\n</pre>",
		];
		const paths = ["甲", "乙"].map(x => path.replace("交付", x + "\x60[终稿]"));
		const a = ':artifact[文档 [终稿]]{path="' + paths[0] + '"}';
		const b = ":artifact[文档 [终稿]](" + paths[1] + ")";
		for (const before of contexts) for (const between of contexts) {
			for (const gap of ["\n", "\n\n"]) {
				const text = [before, a, between, b, "Done"].join(gap);
				const expected = [before, between, "Done"].join(gap);
				for (const eol of ["\n", "\r", "\r\n"]) for (const streaming of [false, true]) {
					const input = (text + (streaming ? "\n:art" : "")).replaceAll("\n", eol);
					const result = parseReply(input, streaming);
					expect(result.body, input).toBe(expected);
					expect(result.files.map(file => file.path), input).toEqual(paths);
				}
			}
		}
	});

	it.each([
		"> - first\n> - second", "> 1. first\n> 2. second", "<br />", "<hr>", "<img src='test'>",
		"</details>", "<p>done</p>", "- <img src='preview.png' />", "1. <br>", "> - <div>done</div>",
		"已加入 <script>\n\n已完成", "#".repeat(72) + " <br>", "1. 操作\n   ~~~sh\n    make\n    ~~~",
		"- 步骤一\n  - \x60\x60\x60sh\n    npm run build\n    \x60\x60\x60",
		"1. 封面\n    <img src='preview.jpg'>", "- 附件\n\t<div>报告</div>",
		"1. <details><summary>图表</summary>\n摘要\n</details>", "See " + "\x60<code>\x60",
	])("does not lose a delivery after %s", before => {
		const next = marker.replace("交付", "另一份");
		const result = parseReply([before, marker, "", "Next", next].join("\n"));
		expect(result.files.map(file => file.path)).toEqual([path, path.replace("交付", "另一份")]);
		expect(result.body).toBe(before + "\n\nNext");
	});

	it("isolates inline HTML examples and punctuation in filenames", () => {
		const other = marker.replace("交付", "另一份");
		const literal = marker.replace("交付", "a\x60b");
		for (const example of ["See <code>\n" + marker + "\n</code>", "See <!--\n" + marker + "\n-->"]) {
			const input = [example, "", literal, other, literal].join("\n");
			const result = parseReply(input);
			expect(result.body).toBe(example);
			expect(result.files).toHaveLength(3);
		}
	});

	it("keeps inline examples in a list, quote or table without swallowing the next file", () => {
		const other = marker.replace("交付", "另一份");
		for (const example of [
			"- <code>\n" + marker + "\n</code>", "> <kbd>\n" + marker + "\n</kbd>",
			"| A | B |\n|---|---|\n| a | b |\nExample \x60\n" + marker + "\n\x60 done",
		]) {
			const result = parseReply(example + "\n" + other);
			expect(result.body).toBe(example);
			expect(result.files).toEqual([{ path: path.replace("交付", "另一份"), label: "錄影" }]);
		}
	});

	it.each([
		"[Example\n%s\n](./note.md)", "![Example\n%s\n](./logo.svg)",
		"[Example](./note.md 'Title\n%s\n')", "![Example](./logo.svg 'Title\n%s\n')",
	])("keeps a multiline Markdown link or image intact (%#)", template => {
		const example = template.replace("%s", () => marker);
		const next = marker.replace("交付", "另一份");
		for (const streaming of [false, true]) {
			expect(parseReply(example, streaming)).toEqual({ body: example, files: [] });
			const parsed = parseReply([example, next].join("\n"), streaming);
			expect(parsed.body).toBe(example);
			expect(parsed.files).toEqual([{ path: path.replace("交付", "另一份"), label: "錄影" }]);
		}
	});

	it("keeps brackets in descriptions without accepting two declarations on one line", () => {
		const label = "文件 [最终版 [第二稿]] (PDF)";
		expect(parseReply(marker.replace("錄影", label)).files).toEqual([{ label, path }]);
		expect(parseReply(marker + " " + marker).files).toEqual([]);
	});

	it.each([
		"- 指令\n  \x60\x60\x60sh\n%s\n  \x60\x60\x60", "1. 示例\n   ~~~ts\n%s\n   ~~~",
		"- \x60\x60\x60md\n  %s\n  \x60\x60\x60", "1. ~~~md\n   %s\n   ~~~",
		"> <pre>\n%s\n</pre>", "## <textarea>\n%s\n</textarea>",
		"- **示例** <textarea>\n%s\n</textarea>",
		"|C|C|\n|-|-|\n|1|2|\n|头|尾|\n|--|--|\n示例 \x60\n%s\n\x60 结束",
		"- 提示\n\n  表格\n  | A | B |\n  |---|---|\n  |a|b|\n示例 \x60\n%s\n\x60 完毕",
	])("keeps examples inside nested Markdown and collects the file after them (%#)", template => {
		const example = template.replace("%s", () => marker);
		const other = marker.replace("交付", "另一份");
		const result = parseReply(example + "\n\nReady\n" + other);
		expect(result.body).toBe(example + "\n\nReady");
		expect(result.files).toEqual([{ path: path.replace("交付", "另一份"), label: "錄影" }]);
	});

	it("does not promote list continuations after a code block into deliveries", () => {
		const image = "<img src='out.png'>\n- 示例\n  " + marker;
		expect(parseReply(image + "\n" + marker).body).toBe(image);
		for (const code of ["  ~~~sh\n  ls\n  ~~~", "  <pre>\n  ls\n  </pre>"]) {
			const example = "- 示例\n" + code + "\n  " + marker;
			expect(parseReply(example + "\n\n" + marker).body).toBe(example);
		}
	});

	it("handles Chinese indentation and CR-only streamed prefixes", () => {
		for (const prefix of ["\u3000", "\u00a0", " \u3000"]) {
			expect(parseReply(prefix + marker + "\nDone").body).toBe("Done");
		}
		expect(parseReply("Done\r:arti", true).body).toBe("Done");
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

	it("keeps literal fences in indented code from hiding a later delivery", () => {
		for (const indent of ["    ", "\t", " \t"]) {
			for (const fence of ["~~~", "\x60\x60\x60"]) {
				const example = indent + fence + "text\n" + indent + "example";
				for (const delivery of [link, marker]) {
					const result = parseReply(example + "\n\n" + delivery);
					expect(result.body).toBe(example);
					expect(result.files).toEqual([{ label: "錄影", path }]);
				}
			}
		}
	});

	it("does not close a real fence at an indented literal fence inside it", () => {
		for (const indent of ["    ", "\t", "- item\n    ", "> quote\n    ", "- ", "1. "]) {
			const example = ["~~~md", indent + "~~~", link.replace("交付", "示例"), "~~~"].join("\n");
			for (const streaming of [false, true]) {
				const parsed = parseReply(example + "\n\n" + marker, streaming);
				expect(parsed.files).toEqual([{ label: "錄影", path }]);
				expect(parsed.body).toBe(example);
			}
		}
	});

	it("still pairs indented list fences across a less indented example", () => {
		for (const [list, indent] of [["- 示例", "    "], ["1. 示例\n   - 语法", "     "]]) {
			for (const gap of ["\n", "\n\n"]) {
				const example = [list + "\n" + indent + "~~~md", link, indent + "~~~"].join(gap);
				const parsed = parseReply(example + "\n\n" + marker);
				expect(parsed.body).toBe(example);
				expect(parsed.files).toEqual([{ label: "錄影", path }]);
			}
		}
	});

	it("keeps a literal closing fence inside a list example", () => {
		for (const literal of ["      ~~~", "\t\t~~~", "  - ~~~", "  1. ~~~"]) {
			const example = ["- 示例", "  ~~~md", literal, "  " + link, "  ~~~"].join("\n");
			const parsed = parseReply(example + "\n\n" + marker);
			expect(parsed.body).toBe(example);
			expect(parsed.files).toEqual([{ label: "錄影", path }]);
		}
	});

	it("keeps list examples following HTML separators out of the card", () => {
		for (const html of ["<br>", "<hr>", "<img src='preview.png'>"]) {
			const example = [html, "1. 示例", "    ~~~md", link, "    ~~~"].join("\n");
			const parsed = parseReply(example + "\n\n" + marker);
			expect(parsed.body).toBe(example);
			expect(parsed.files).toEqual([{ label: "錄影", path }]);
		}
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
		const other = marker.replace("交付", "另一份");
		const raw = [example, "", "Ready", marker, bad, other, "", "Closing note", "", example].join("\n");
		const result = parseReply(raw, false, files => files.map(file => file.path).join("\n"));
		expect(result.body).toBe([
			example, "", "Ready", "", path, "", bad, "", path.replace("交付", "另一份"), "", "Closing note", "", example,
		].join("\n"));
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

	it("accepts only known status values from saved entries and none from the model", () => {
		const data = { label: "NEW: report", path };
		for (const status of ["new", "modified"]) {
			expect(readFiles([{ ...data, status }])).toEqual([{ ...data, status }]);
		}
		for (const status of ["", null, "\x1b[32mNEW", "NEW", "created", {}]) {
			expect(readFiles([{ ...data, status }])).toEqual([data]);
		}
		expect(parseReply(marker.replace("錄影", data.label)).files).toEqual([data]);
	});

	it("deduplicates and validates replayed entries", () => {
		const file = { label: "first", path };
		expect(readFiles([null, {}, file, { ...file, label: "duplicate" },
			{ path, label: "\x1b" }, { label: "", path: "bad" }])).toEqual([file]);
		expect(readFiles(null)).toEqual([]);
	});
});
