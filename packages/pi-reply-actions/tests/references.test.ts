import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { marker, readPage, tagReplies } from "../references.ts";
import { assistantText, entryType, forkPoint, replyFor, type Message } from "../reply.ts";

function user(text: string): Message {
	return { role: "user", content: [{ type: "text", text }], timestamp: 0 };
}

function answer(text: string, timestamp = 1): Message {
	return { role: "assistant", stopReason: "stop", timestamp, content: [
		{ type: "thinking", thinking: "private" }, { type: "text", text, textSignature: "signature" },
	] } as Message;
}

function entry(id: string, message: Message): SessionEntry {
	return { type: "message", id, message, timestamp: "", parentId: null };
}

function bar(id: string): SessionEntry {
	return { type: "custom", id, customType: entryType, timestamp: "", parentId: null };
}

const id = "12abcdef";
const source = entry(id, answer("第一条"));
const other = entry("98765432", answer("第二条", 3));
const ask = entry("question", user(marker(id) + " 继续"));
const edit: SessionEntry = { type: "context_edit", id: "hide", targetId: id, replacement: null, timestamp: "", parentId: null };

describe("stable reply selection", () => {
	it("keeps Files in either registration order without forking into a subsequent turn", () => {
		const files = { ...bar("files"), customType: "pi-artifacts" } as SessionEntry;
		expect(forkPoint([source, files, bar("A"), ask], "A")).toBe("A");
		expect(forkPoint([source, bar("A"), files, ask], "A")).toBe("files");
		expect(forkPoint([source, bar("A"), ask, other, files], "A")).toBe("A");
		expect(forkPoint([source, files], "missing")).toBeUndefined();
	});

	it("counts final replies, not tool commentary or metadata", () => {
		const branch = [source, bar("A"), entry("q", user("问题")), entry("status", answer("Working…", 2)),
			other, { ...bar("files"), customType: "pi-artifacts" } as SessionEntry, bar("B")];
		expect(replyFor(branch, "A")).toEqual({ id, text: "第一条", copyNumber: 2 });
		expect(replyFor(branch, "B")).toMatchObject({ text: "第二条", copyNumber: 1 });
		expect(replyFor(branch, "files")).toBeUndefined();
		expect(replyFor(branch, "missing")).toBeUndefined();
	});

	it("never points /copy-reply at a newer message from the same user turn", () => {
		expect(replyFor([source, bar("A"), other], "A")).toEqual({ id, text: "第一条", copyNumber: undefined });
		expect(replyFor([source, ask, bar("A")], "A")).toBeUndefined();
		expect(replyFor([source, entry("empty", answer("  ")), bar("A")], "A")).toBeUndefined();
	});

	it("leaves normal conversations alone", () => {
		const getEntries = vi.fn(() => [source]);
		expect(tagReplies([answer(marker(id)), user("[Q1]")], getEntries)).toBeUndefined();
		expect(getEntries).not.toHaveBeenCalled();
	});

	it("tags only cited answers in the provider copy, never the session or the user's words", () => {
		const messages = [answer("第一条"), answer("第二条", 3), user(marker(id) + marker(id))];
		const tagged = tagReplies(messages, () => [source, other, ask])!;
		expect(assistantText(tagged[0])).toBe("第一条\n\n[reply:12abcdef]");
		expect(assistantText(messages[0])).toBe("第一条");
		expect(tagged[0]).toMatchObject({ content: [{ thinking: "private" }, { textSignature: "signature" }] });
		expect(tagged[1]).toBe(messages[1]);
		expect(tagged[2]).toBe(messages[2]);
	});

	it("can cite several replies with the same wording", () => {
		const same = answer("第一条", 2);
		const messages = [answer("第一条"), same, user(marker(id) + marker(other.id))];
		const tagged = tagReplies(messages, () => [source, entry(other.id, same)])!;
		expect(assistantText(tagged[0])).toContain(marker(id));
		expect(assistantText(tagged[1])).toContain(marker(other.id));
	});

	it("does not guess if hidden, edited, ambiguous or cited before the answer", () => {
		const messages = [answer("第一条"), user(marker(id))];
		for (const entries of [[], [source, edit]]) expect(tagReplies(messages, () => entries)).toEqual(messages);
		for (const input of [[...messages].reverse(), [answer("changed"), messages[1]], [answer("第一条"), ...messages]]) {
			expect(tagReplies(input, () => [source])).toEqual(input);
		}
	});

	it("pages just the referred text after compaction without splitting emoji", () => {
		const branch = [entry(id, answer("字".repeat(1199) + "🫖好")), { type: "compaction" } as SessionEntry, ask];
		expect(readPage(branch, id)).toBe("字".repeat(1199) + "🫖\n\n[Next offset: 1200]");
		expect(readPage(branch, id, 1200)).toBe("好");
		for (const bad of [-1, 0.5, 1201]) expect(() => readPage(branch, id, bad)).toThrow("Offset");
	});

	it("refuses unreferenced, unrelated and redacted content", () => {
		for (const branch of [[other, ask], [source], [ask, source], [source, ask, edit], [source, entry("x", answer(marker(id)))]]) {
			expect(() => readPage(branch, id)).toThrow("No such referenced reply");
		}
	});
});
