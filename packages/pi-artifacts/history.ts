// Match saved cards to replies on the active branch. Never write to historical sessions.
import { pathToFileURL } from "node:url";
import type { ExtensionAPI, ExtensionContext, SessionEntry, SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import { shorten } from "./card.ts";
import { localPath, parseReply, pathKey, readFiles, type Artifact } from "./declarations.ts";

export const entryType = "pi-artifacts";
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
	const saved = cardOwners(branch);
	return readFiles(branch.toReversed().flatMap(entry => {
		if (entry.type === "custom" && entry.customType === entryType && Array.isArray(entry.data)) return entry.data;
		if (entry.type === "message" && entry.message.role === "assistant") {
			return missingFiles(declarations(entry.message), saved.get(entry.id));
		}
		return [];
	}));
}

// Resolve an old ~/ spelling only if the saved paths confirm the same home.
function missingFiles(files: Artifact[], saved?: Artifact[]) {
	if (!saved) return readFiles(files);
	const paths = new Set(saved.map(file => pathKey(file.path)));
	const sameHome = files.some(file => {
		const path = file.path.startsWith("~/") && localPath(file.path);
		return path && paths.has(pathKey(path));
	});
	const candidates = sameHome ? files : files.filter(file => !file.path.startsWith("~/"));
	return readFiles(candidates).filter(file => !paths.has(pathKey(file.path)));
}

// Pi can insert other custom entries between an assistant reply and its card.
function cardOwners(branch: SessionEntry[]) {
	const owners = new Map<string, Artifact[]>();
	let reply: string | undefined;
	for (const entry of branch) {
		if (entry.type === "message") reply = entry.message.role === "assistant" ? entry.id : undefined;
		if (reply && entry.type === "custom" && entry.customType === entryType && Array.isArray(entry.data)) {
			owners.set(reply, readFiles(entry.data));
		}
	}
	return owners;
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
			if (blocks.some(raw => raw !== blocks[0])) return text;
			const source = blocks[0] ?? text;
			const { body, files } = parseReply(source);
			if (!files.length) return text;
			if (!id) return body;
			const missing = missingFiles(files, this.savedFiles(id));
			return missing.length ? fallbackLinks(body, missing) : body;
		}, { messageTypes: ["assistant"] });
		return (message: SessionMessageEntry["message"]) => { live = message; };
	}

	private savedFiles(id: string) {
		if (!this.session) return;
		const leaf = this.session.getLeafId();
		if (this.leaf !== leaf) {
			this.saved = cardOwners(this.session.getBranch());
			this.leaf = leaf;
		}
		return this.saved.get(id);
	}
}

// A branch can end at a reply before the card, or predate the renderer.
function fallbackLinks(body: string, files: Artifact[]) {
	const links = files.map(({ path }) => {
		const label = shorten(path).replace(/[\\\[\]\x60*_<>!&~]/g, "\\$&");
		return "- [" + label + "](<" + pathToFileURL(path).href + ">)";
	});
	return [links.join("\n"), body].filter(Boolean).join("\n\n");
}
