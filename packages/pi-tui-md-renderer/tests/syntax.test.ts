import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { extendMarkdown } from "../syntax.ts";

const plain = (text: string) => stripTerminalSequences(text);

it("styles ==highlight== only in prose and keeps code literal", () => {
	const source = "这段 ==重点内容== 需要高亮，`==代码==` 不变。\n\n```md\n==围栏==\n```\n\n转义 \\==文字== 保持原文。";
	const output = extendMarkdown(source, false);
	expect(plain(output)).toContain("这段 重点内容 需要高亮，`==代码==` 不变。");
	expect(plain(output)).toContain("```md\n==围栏==\n```");
	expect(plain(output)).toContain("转义 \\==文字== 保持原文。");
	expect(output).toContain("\x1b[48;");
	expect(output).toContain("重点内容");
	expect(output).not.toContain("==重点内容==");
});

it("collects footnotes, numbers references in order, and leaves unmatched markers alone", () => {
	const source = [
		"Pi 默认不联网[^1]，扩展按需开启[^b]，再引用[^1]，未定义[^missing]。",
		"",
		"[^1]: 只处理本地文件。",
		"[^b]: 例如脚注和定义列表。",
		"[^unused]: 不会被列出。",
		"",
		"```md",
		"[^1]: 代码里的定义不处理",
		"```",
	].join("\n");
	const output = extendMarkdown(source, false);
	const text = plain(output);
	expect(text).toContain("Pi 默认不联网[1]，扩展按需开启[2]，再引用[1]，未定义[^missing]。");
	expect(text).toContain("[1] 只处理本地文件。");
	expect(text).toContain("[2] 例如脚注和定义列表。");
	expect(text).not.toContain("不会被列出");
	expect(text).toContain("[^1]: 代码里的定义不处理");
	expect(text).toContain("---");
	expect(output).toContain("\x1b[38;");
});

it("supports indented footnote continuations and leaves extension-free source identical", () => {
	const source = "正文[^1]\n\n[^1]: 第一行\n    第二行";
	expect(plain(extendMarkdown(source, false))).toContain("[1] 第一行 第二行");
	const untouched = "普通文本 `a == b`\n\n```md\na == b\n```\n";
	expect(extendMarkdown(untouched, false)).toBe(untouched);
});
