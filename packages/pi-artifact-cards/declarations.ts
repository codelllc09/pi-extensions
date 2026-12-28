// A declaration is a standalone line outside fenced code in an assistant text block.
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { Marked } from "@earendil-works/pi-tui";

export type FileStatus = "new" | "modified";

export interface Artifact {
	label: string;
	path: string;
	status?: FileStatus;
}

const marker = /^:artifact(?:\[([^\r\n]*)\])?\{path="([^"]+)"\}$/;
const unsafe = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

const markdown = new Marked();

export function parseReply(
	text: string, streaming = false, renderFiles?: (files: Artifact[]) => string,
): { body: string; files: Artifact[] } {
	const unchanged = { body: text, files: [] };
	if (!text.includes(":artifact") && !(streaming && /(?:^|[\r\n])[ \u00a0\u3000]{0,3}:[a-z]{0,7}\s*$/.test(text))) return unchanged;
	const lines = text.trimEnd().split(/\r\n?|\n/);
	const eligible = declarationLines(lines);
	const hidden = new Map<number, Artifact | undefined>();
	const files: Artifact[] = [];
	for (const [i, raw] of lines.entries()) {
		if (!eligible.has(i)) continue;
		const line = raw.trim();
		const final = streaming && i === lines.length - 1;
		if (!/^:artifact[\[{]/.test(line) && !(final && ":artifact".startsWith(line))) continue;
		const match = marker.exec(line);
		if (!match || !balancedLabel(match[1]) || unsafe.test(line) || !localPath(match[2])) {
			if (final && !match) hidden.set(i, undefined);
			continue;
		}

		// Collect across paragraphs. Keep the spelling until a saved card can confirm the home.
		const file = { label: match[1]?.trim() ?? "", path: match[2] };
		files.push(file);
		hidden.set(i, file);
	}
	if (!hidden.size) return unchanged;
	return { body: renderBody(lines, hidden, renderFiles), files };
}

// Marked may rewrite lists and quotes. Tag source rows in a copy so neither repeated text
// nor Markdown punctuation in filenames can change which lines are hidden.
function declarationLines(lines: string[]) {
	const tagged = lines.map((line, i) => {
		const prefix = /^([ \u00a0\u3000]{0,3}):(?:artifact[\[{]|[a-z]{0,8}$)/.exec(line);
		if (prefix) return " ".repeat(prefix[1].length) + ":\0" + i + "\0";
		return line.replaceAll("\0", " ");
	});
	const allowed = new Set<number>();
	const tag = /:\0(\d+)\0/g;
	const probe = tagged.map(markdownLine).join("\n");
	// Treat table rows as prose here. A table can split a later code span across cells.
	for (const block of markdown.lexer(probe, { gfm: false })) {
		if (!block.raw.includes("\0") || block.type === "code" || block.type === "html") continue;
		const nested = block.type === "list" || block.type === "blockquote";
		for (const match of block.raw.matchAll(tag)) {
			const i = Number(match[1]);
			if (!nested || lines[i].startsWith(":")) allowed.add(i);
		}
		markdown.walkTokens([block], token => {
			if (token.type === "code" || token.type === "codespan" || token.type === "html" ||
				token.type === "link" || token.type === "image" || (token.type === "text" && token.escaped)) {
				for (const match of token.raw.matchAll(tag)) allowed.delete(Number(match[1]));
			}
		});
	}
	// Use the original indentation to keep list continuations inside their examples.
	if (tagged.some(line => /^ +:\0/.test(line))) {
		for (const block of markdown.lexer(tagged.join("\n"))) {
			if (block.type !== "list" && block.type !== "blockquote" && block.type !== "table") continue;
			for (const match of block.raw.matchAll(tag)) {
				const i = Number(match[1]);
				if (!lines[i].startsWith(":")) allowed.delete(i);
			}
		}
	}
	return allowed;
}

// Keep example fences paired when list contents are less indented than the fences.
// Make HTML separators inline so an image or a line break cannot swallow a delivery.
function markdownLine(line: string, i: number, lines: string[]) {
	const fence = /^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(?=(?:`{3,}|~{3,}))/.exec(line);
	if (fence) return line.slice(fence[0].length);
	if (!line.includes("<")) return line;
	const raw = /(<(?:pre|script|style|textarea)\b[^>]*>)\s*$/i.exec(line);
	if (raw) {
		// A tag mentioned at the end of a paragraph is not a standalone example.
		if (line.slice(0, raw.index).trim() && !lines[i + 1]?.trim()) return "x";
		return raw[1];
	}
	return line.replace(/^[ \t]*(?:(?:[>#+*-]|\d{1,9}[.)])[ \t]*)*(?=<\/?[a-z][^>]*>)/i, "$&x ");
}

function balancedLabel(label = "") {
	let depth = 0;
	for (const char of label) {
		if (char === "[") depth++;
		if (char === "]" && --depth < 0) return false;
	}
	return depth === 0;
}

// For replies without a saved card, restore links where each group appeared.
function renderBody(lines: string[], hidden: Map<number, Artifact | undefined>, renderFiles?: (files: Artifact[]) => string) {
	const body: string[] = [];
	for (let i = 0; i < lines.length;) {
		if (!hidden.has(i)) {
			body.push(lines[i++]);
			continue;
		}
		let blank = !body.at(-1)?.trim();
		while (body.length && !body.at(-1)?.trim()) body.pop();
		const group: Artifact[] = [];
		while (i < lines.length && (hidden.has(i) || !lines[i].trim())) {
			const file = hidden.get(i);
			if (file) group.push(file);
			if (!lines[i].trim()) blank = true;
			i++;
		}
		const replacement = renderFiles?.(group);
		if (replacement) {
			if (body.length) body.push("");
			body.push(replacement);
			blank = true;
		}
		if (blank && body.length && i < lines.length) body.push("");
	}
	return body.join("\n");
}

export function localPath(value: string, platform = process.platform): string | undefined {
	if (!value || unsafe.test(value)) return;
	const windows = platform === "win32";
	const paths = windows ? win32 : posix;
	if (value.startsWith("~/")) value = paths.join(homedir(), value.slice(2));
	// Avoid probing network shares, device namespaces or paths on an implicit drive.
	if (windows) {
		if (!/^[a-z]:[\\/]/i.test(value) || value.slice(2).includes(":")) return;
	} else if (!value.startsWith("/") || value.startsWith("//")) return;
	return paths.normalize(value);
}

export function pathKey(path: string, platform = process.platform) {
	return platform === "win32" ? path.toLowerCase() : path;
}

// Session files may come from another machine. Validate before stat or display.
export function readFiles(data: unknown): Artifact[] {
	if (!Array.isArray(data)) return [];
	const files = new Map<string, Artifact>();
	for (const item of data) {
		if (typeof item?.path !== "string" || typeof item.label !== "string" || unsafe.test(item.label)) continue;
		const path = localPath(item.path);
		if (!path) continue;
		const key = pathKey(path);
		if (files.has(key)) continue;
		const file: Artifact = { path, label: item.label };
		if (item.status === "new" || item.status === "modified") file.status = item.status;
		files.set(key, file);
	}
	return [...files.values()];
}
