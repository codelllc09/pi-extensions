// A declaration is a standalone line outside fenced code in an assistant text block.
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { Marked } from "@earendil-works/pi-tui";

export interface Artifact {
	label: string;
	path: string;
}

const marker = /^:artifact(?:\[([^\]\r\n]*)\])?\{path="([^"]+)"\}$/;
const unsafe = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

const markdown = new Marked();

export function parseReply(
	text: string, streaming = false, renderFiles?: (files: Artifact[]) => string,
): { body: string; files: Artifact[] } {
	const unchanged = { body: text, files: [] };
	if (!text.includes(":artifact") && !(streaming && /(?:^|\n) {0,3}:[a-z]{0,7}\s*$/.test(text))) return unchanged;
	const lines = text.trimEnd().split(/\r\n?|\n/);
	const eligible = declarationLines(lines.join("\n"));
	const hidden = new Set<number>();
	const files: Artifact[] = [];
	let separate = true;
	for (const [i, raw] of lines.entries()) {
		if (!raw.trim()) continue;
		const line = raw.trim();
		const final = streaming && i === lines.length - 1;
		const prefix = final && ":artifact".startsWith(line);
		if (!eligible.has(i) || (!prefix && !/^:artifact[\[{]/.test(line))) {
			separate = true;
			continue;
		}
		const match = marker.exec(line);
		if (!match || unsafe.test(line) || !localPath(match[2])) {
			if (final && !match) hidden.add(i);
			continue;
		}

		// Keep the last group, leaving malformed lines visible without losing adjacent files.
		if (separate) {
			hidden.clear();
			files.length = 0;
			separate = false;
		}
		// Keep the spelling until readFiles resolves it. A saved card may come from another home.
		files.push({ label: match[1]?.trim() ?? "", path: match[2] });
		hidden.add(i);
	}
	if (!hidden.size) return unchanged;
	return { body: renderBody(lines, hidden, renderFiles?.(files)), files };
}

// Pi's Markdown lexer handles fenced examples, HTML and code spans, including nested markup.
// A flush-left declaration can immediately follow a list or table without a blank line.
function declarationLines(source: string) {
	const allowed = new Set<number>();
	let cursor = 0;
	let row = 0;
	for (const block of markdown.lexer(source)) {
		const start = source.indexOf(block.raw, cursor);
		if (start < 0) break;
		row += source.slice(cursor, start).split("\n").length - 1;
		const rows = block.raw.split("\n").length;
		const prose = block.type === "paragraph" || block.type === "heading";
		if (prose || block.type === "list" || block.type === "table" || block.type === "blockquote") {
			let plain = block.raw;
			if (block.raw.includes("`")) {
				markdown.walkTokens([block], token => {
					if (token.type === "codespan" && token.raw.includes("\n")) {
						plain = plain.replace(token.raw, () => token.raw.replace(/:/g, " "));
					}
				});
			}
			for (const [i, line] of plain.split("\n").entries()) {
				if ((prose ? /^ {0,3}:/ : /^:/).test(line)) allowed.add(row + i);
			}
		}
		row += rows - 1;
		cursor = start + block.raw.length;
	}
	return allowed;
}

// Restore missing links at the original group, separated from the surrounding prose.
function renderBody(lines: string[], hidden: Set<number>, replacement = "") {
	const body: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (!hidden.has(i)) {
			body.push(lines[i]);
			continue;
		}
		let blank = !body.at(-1)?.trim();
		while (body.length && !body.at(-1)?.trim()) body.pop();
		while (i + 1 < lines.length && (hidden.has(i + 1) || !lines[i + 1].trim())) {
			if (!lines[++i].trim()) blank = true;
		}
		if (replacement) {
			if (body.length) body.push("");
			body.push(replacement);
			replacement = "";
			blank = true;
		}
		if (blank && body.length && i + 1 < lines.length) body.push("");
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
		if (!files.has(key)) files.set(key, { path, label: item.label });
	}
	return [...files.values()];
}
