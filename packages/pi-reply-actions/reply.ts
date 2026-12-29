// A bar stores no reply text. Resolve its place in the active branch only on click.
import type { SessionEntry, SessionMessageEntry } from "@earendil-works/pi-coding-agent";

export const entryType = "pi-reply-actions";
export type Message = SessionMessageEntry["message"];

export function assistantText(message: Message) {
	if (message.role !== "assistant") return "";
	const parts: string[] = [];
	for (const block of message.content) {
		if (block.type === "text" && block.text.trim()) parts.push(block.text);
	}
	return parts.join("\n\n").trim();
}

export function replyFor(branch: SessionEntry[], barId: string) {
	let beforeBar = false;
	let turns = 0;
	let counted = false;
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.id === barId) {
			if (entry.type !== "custom" || entry.customType !== entryType) return;
			beforeBar = true;
		}
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (beforeBar) {
			const text = assistantText(message);
			if (!text || message.role !== "assistant" || message.stopReason !== "stop") return;
			// /copy-reply only sees the last assistant text per user turn.
			return { id: entry.id, text, copyNumber: counted ? undefined : turns + 1 };
		}
		if (message.role === "user") counted = false;
		if (counted || message.role !== "assistant" || !message.content.some(p => p.type === "text" && p.text.trim())) continue;
		turns++;
		counted = true;
	}
}

// pi-artifact-cards can append the same reply's Files entry after the bar.
// Keep it when forking, without carrying over later messages or unrelated state.
export function forkPoint(branch: SessionEntry[], barId: string) {
	const index = branch.findIndex(e => e.id === barId);
	if (index < 0) return;
	for (let i = index + 1; i < branch.length; i++) {
		const entry = branch[i];
		if (entry.type !== "custom") break;
		if (entry.customType === "pi-artifacts") return entry.id;
	}
	return barId;
}
