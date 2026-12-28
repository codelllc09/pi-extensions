// A declaration is a standalone line at the end of an assistant text block.
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

export interface Artifact {
	label: string;
	path: string;
}

const marker = /^:artifact(?:\[([^\]\r\n]*)\])?\{path="([^"]+)"\}$/;
const unsafe = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

export function parseReply(text: string, streaming = false): { body: string; files: Artifact[] } {
	const unchanged = { body: text, files: [] };
	if (!text.includes(":artifact")) return unchanged;
	const lines = text.trimEnd().split(/\r?\n/);
	const files: Artifact[] = [];
	let start = lines.length;
	// Keep a partially streamed final marker off screen. On completion, show malformed text verbatim.
	const last = lines[start - 1];
	if (streaming && /^:artifact[\[{]/.test(last) && !marker.test(last)) start--;
	while (start > 0) {
		const line = lines[start - 1].trimEnd();
		if (line) {
			const match = marker.exec(line);
			if (!match || unsafe.test(line)) break;
			const path = localPath(match[2]);
			if (!path) break;
			files.push({ label: match[1]?.trim() ?? "", path });
		}
		start--;
	}
	if (start === lines.length || insideFence(lines, start)) return unchanged;
	return { body: lines.slice(0, start).join("\n"), files: files.reverse() };
}

// Ignore examples, including an unfinished code block during streaming.
function insideFence(lines: string[], end: number): boolean {
	let fence = "";
	for (let i = 0; i < end; i++) {
		const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
		if (!match) continue;
		if (!fence) fence = match[1];
		else if (match[1].startsWith(fence) && !match[2].trim()) fence = "";
	}
	return !!fence;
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

// Session files may come from another machine. Validate before stat or display.
export function readFiles(data: unknown): Artifact[] {
	if (!Array.isArray(data)) return [];
	const files = new Map<string, Artifact>();
	for (const item of data) {
		if (typeof item?.path !== "string" || typeof item.label !== "string" || unsafe.test(item.label)) continue;
		const path = localPath(item.path);
		if (!path) continue;
		const key = process.platform === "win32" ? path.toLowerCase() : path;
		if (!files.has(key)) files.set(key, { path, label: item.label });
	}
	return [...files.values()];
}
