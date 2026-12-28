// Match saved cards to replies on the active branch. Never write to historical sessions.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI, ExtensionContext, SessionEntry, SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import { shorten } from "./card.ts";
import { localPath, parseReply, pathKey, readFiles, type Artifact } from "./declarations.ts";

// Keep both persisted types so existing sessions need no migration.
export const entryType = "pi-artifacts";
export const changeEntryType = "pi-changes";
type Session = ExtensionContext["sessionManager"];

// A provider can report "stop" alongside tool calls. Old sessions may lack valid content.
function finalText(message: SessionMessageEntry["message"]): string[] {
	if (message.role !== "assistant" || message.stopReason !== "stop") return [];
	const { content } = message;
	if (!Array.isArray(content) || content.some(block => block?.type === "toolCall")) return [];
	return content.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []);
}

export function declarations(message: SessionMessageEntry["message"]) {
	return finalText(message).flatMap(text => parseReply(text).files);
}

export function branchFiles(branch: SessionEntry[]) {
	const cards = cardIndex(branch);
	return readFiles(branch.toReversed().flatMap(entry => {
		if (entry.type === "custom" && entry.customType === entryType) return cards.get(entry.id) ?? readFiles(entry.data);
		if (entry.type === "message" && entry.message.role === "assistant" && !cards.has(entry.id)) {
			return declarations(entry.message);
		}
		return [];
	}));
}

// Older cards saved only the last group. Preserve stored paths and labels in declaration order.
function completeCard(files: Artifact[], saved: Artifact[]) {
	const byPath = new Map(saved.map(file => [pathKey(file.path), file]));
	const sameHome = files.some(file => {
		const path = file.path.startsWith("~/") && localPath(file.path);
		return path && byPath.has(pathKey(path));
	});
	const candidates = sameHome ? files : files.filter(file => !file.path.startsWith("~/"));
	const ordered = readFiles(candidates).map(file => byPath.get(pathKey(file.path)) ?? file);
	return readFiles([...ordered, ...saved]);
}

// Index both ends of each pair so the body, card and picker agree. No session entries are modified.
function cardIndex(branch: SessionEntry[], previous?: Map<string, Artifact[]>) {
	const cards = new Map<string, Artifact[]>();
	let reply: SessionMessageEntry | undefined;
	for (const entry of branch) {
		if (entry.type === "message") reply = entry.message.role === "assistant" ? entry : undefined;
		if (!reply || entry.type !== "custom" || entry.customType !== entryType) continue;
		let card = previous?.get(entry.id);
		if (!card) {
			const saved = readFiles(entry.data);
			if (!saved.length) continue;
			card = completeCard(declarations(reply.message), saved);
		}
		cards.set(reply.id, card);
		cards.set(entry.id, card);
		reply = undefined;
	}
	return cards;
}

export class Transcript {
	private session?: Session;
	private leaf?: string | null;
	private saved = new Map<string, Artifact[]>();

	reset(session?: Session) {
		this.session = session;
		this.leaf = undefined;
		this.saved.clear();
	}

	// Live assistant components keep the transformer registered at message_start.
	// A separate closure per reply avoids collisions when identical text is retried.
	bind(pi: ExtensionAPI) {
		let live: SessionMessageEntry["message"] | undefined;
		pi.registerMarkdownTransformer((text, ctx) => {
			if (ctx.isStreaming) return parseReply(text, true).body;
			if (!text.includes(":artifact")) return text;
			const id = ctx.messageId;
			const entry = id ? this.session?.getEntry(id) : undefined;
			const message = id ? (entry?.type === "message" ? entry.message : undefined) : live;
			const content = message ? finalText(message) : [text];
			if (!content.length) return text;

			// Pi trims the text before transformation, but leading spaces can indicate code.
			const blocks = content.filter(raw => raw.trim() === text);
			const source = blocks[0] ?? text;
			const saved = id ? this.savedCard(id) : undefined;
			const restore = id ? (files: Artifact[]) => fallbackLinks(files, saved) : undefined;
			const { body, files } = parseReply(source, false, restore);
			if (!files.length) return text;
			// The host supplies no block index. Keep genuine code if only its indentation differs.
			if (blocks.some(raw => raw !== source && parseReply(raw, false, restore).body.trim() !== body.trim())) return text;
			return body;
		}, { messageTypes: ["assistant"] });
		return (message: SessionMessageEntry["message"]) => { live = message; };
	}

	savedCard(id: string) {
		if (!this.session) return;
		const leaf = this.session.getLeafId();
		if (this.leaf !== leaf) {
			this.saved = cardIndex(this.session.getBranch(), this.saved);
			this.leaf = leaf;
		}
		return this.saved.get(id);
	}

	// Filter only files from the adjacent card on this branch, including recovered rows.
	changeRows(id: string | null, data: unknown) {
		const session = this.session;
		if (!session || !Array.isArray(data)) return data;
		const seen = new Set<string>();
		while (id && !seen.has(id)) {
			seen.add(id);
			const entry = session.getEntry(id);
			if (!entry || entry.type === "message" || entry.type === "branch_summary") break;
			id = entry.parentId;
			if (entry.type !== "custom") continue;
			if (entry.customType === changeEntryType) break;
			if (entry.customType !== entryType) continue;
			if (typeof entry.id !== "string") break;
			const files = this.savedCard(entry.id);
			if (!files?.length) break;
			const delivered = new Set(files.map(file => pathKey(file.path)));
			const cwd = session.getCwd();
			const header = session.getHeader();
			// Forks rewrite the header cwd without rebasing the saved relative paths.
			if (header?.parentSession || !header?.cwd || pathKey(resolve(header.cwd)) !== pathKey(resolve(cwd))) break;
			return data.filter(row => typeof row?.path === "string" && !delivered.has(pathKey(resolve(cwd, row.path))));
		}
		return data;
	}
}

// A branch can end at a reply before the card, or predate the renderer.
function fallbackLinks(files: Artifact[], saved?: Artifact[]) {
	const escape = (s: string) => s.replace(/[\\\[\]\x60*_<>!&~$]/g, "\\$&");
	if (saved) {
		// The same ~/ path can point to a different file on another machine.
		return files.filter(file => {
			if (!file.path.startsWith("~/")) return false;
			const path = localPath(file.path);
			return path && !saved.some(item => pathKey(item.path) === pathKey(path));
		}).map(file => "- " + escape(file.path)).join("\n");
	}
	return readFiles(files).map(({ path }) =>
		"- [" + escape(shorten(path)) + "](<" + pathToFileURL(path).href + ">)",
	).join("\n");
}
