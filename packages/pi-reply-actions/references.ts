// Match a compact draft reference to the existing answer. Do not rewrite the session log.
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { assistantText, type Message } from "./reply.ts";

export function marker(id: string) {
	return "[reply:" + id + "]";
}

export function references(pi: ExtensionAPI) {
	pi.on("context", (event, ctx) => {
		const messages = tagReplies(event.messages, () => ctx.sessionManager.buildContextEntries());
		if (messages) return { messages };
	});

	// Compaction can hide the target. Read only replies the user referenced on this branch.
	pi.registerTool({
		name: "read_reply",
		label: "Read reply",
		description: "If a user cites [reply:ID] and the matching answer is absent, read that answer by ID in small pages.",
		parameters: Type.Object({
			id: Type.String(),
			offset: Type.Optional(Type.Integer({ minimum: 0, description: "Zero-based character offset" })),
		}),
		async execute(_call, { id, offset }, _signal, _update, ctx) {
			const text = readPage(ctx.sessionManager.getBranch(), id, offset);
			return { content: [{ type: "text", text }], details: {} };
		},
	});
}

function referenceIds(message: Message) {
	if (message.role !== "user") return [];
	const text = typeof message.content === "string" ? message.content :
		message.content.map(p => p.type === "text" ? p.text : "").join("\n");
	return Array.from(text.matchAll(/\[reply:([a-f0-9-]{8,36})\]/g), match => match[1]);
}

export function tagReplies(messages: Message[], getEntries: () => SessionEntry[]) {
	const refs = new Map<string, number>();
	const positions = new Map<number, number>();
	for (const [i, message] of messages.entries()) {
		if (message.role === "user") {
			for (const id of referenceIds(message)) refs.set(id, i);
		} else if (message.role === "assistant") {
			// Context hooks receive clones without entry IDs. Don't guess on timestamp ties.
			positions.set(message.timestamp, positions.has(message.timestamp) ? -1 : i);
		}
	}
	if (!refs.size) return;

	const entries = getEntries();
	for (const entry of entries) {
		if (entry.type === "context_edit") refs.delete(entry.targetId);
	}
	const result = messages.slice();
	for (const entry of entries) {
		const citedAt = refs.get(entry.id);
		if (citedAt === undefined || entry.type !== "message" || entry.message.role !== "assistant") continue;
		const index = positions.get(entry.message.timestamp);
		if (index === undefined || index < 0 || index >= citedAt) continue;
		const match = messages[index];
		if (match.role !== "assistant" || match.stopReason !== "stop" || assistantText(match) !== assistantText(entry.message)) continue;
		// A separate text block can become a separate assistant message in provider adapters.
		const content = match.content.slice();
		const last = content.findLastIndex(p => p.type === "text");
		const part = content[last];
		if (part?.type !== "text") continue;
		content[last] = { ...part, text: part.text + "\n\n" + marker(entry.id) };
		result[index] = { ...match, content };
	}
	return result;
}

export function readPage(branch: SessionEntry[], id: string, offset = 0) {
	const index = branch.findIndex(e => e.id === id);
	const entry = branch[index];
	// Respect redactions, even when they predate the latest compaction.
	if (entry?.type !== "message" || entry.message.role !== "assistant" || entry.message.stopReason !== "stop" ||
		branch.some(e => e.type === "context_edit" && e.targetId === id) ||
		!branch.some((e, i) => i > index && e.type === "message" && referenceIds(e.message).includes(id))) {
		throw new Error("No such referenced reply on this branch.");
	}
	const chars = Array.from(assistantText(entry.message));
	if (!Number.isSafeInteger(offset) || offset < 0 || offset >= chars.length) throw new Error("Offset outside reply.");
	const end = offset + 1200;
	const more = end < chars.length ? "\n\n[Next offset: " + end + "]" : "";
	return chars.slice(offset, end).join("") + more;
}
