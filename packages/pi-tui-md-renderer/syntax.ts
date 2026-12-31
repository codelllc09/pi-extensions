// Display-only Markdown extensions: ==highlight== and [^footnotes].
import { paintTheme } from "./presets/minimal.ts";

type Line = string;
type Fence = { char: string; size: number };

export function extendMarkdown(source: string, light: boolean): string {
	if (!source.includes("==") && !source.includes("[^")) return source;
	const paint = paintTheme(light);
	const definitions = new Map<string, string>();
	const body: Line[] = [];
	const lines = source.split("\n");
	let fence: Fence | undefined;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const opened = fence ? undefined : fenceOpen(line);
		if (fence) {
			body.push(line);
			if (fenceClosed(line, fence)) fence = undefined;
			continue;
		}
		if (opened) {
			fence = opened;
			body.push(line);
			continue;
		}
		const definition = /^ {0,3}\[\^([^\]]+)\]:[ \t]*(.*)$/.exec(line);
		if (!definition) {
			body.push(line);
			continue;
		}
		let text = definition[2].trim();
		while (i + 1 < lines.length && /^(?: {2,}|\t)\S/.test(lines[i + 1]) &&
			!/^ {0,3}\[\^[^\]]+\]:/.test(lines[i + 1])) {
			text += " " + lines[++i].trim();
		}
		definitions.set(definition[1].trim(), text);
	}

	const numbers = new Map<string, number>();
	const ordered: string[] = [];
	fence = undefined;
	const output = body.map(line => {
		if (fence) {
			if (fenceClosed(line, fence)) fence = undefined;
			return line;
		}
		const opened = fenceOpen(line);
		if (opened) {
			fence = opened;
			return line;
		}
		return mapOutsideCode(line, text => {
			const refs = text.replace(/\[\^([^\]]+)\]/g, (match, raw: string, offset: number, whole: string) => {
				if (whole[offset - 1] === "\\") return match;
				const id = raw.trim();
				if (!definitions.has(id)) return match;
				let number = numbers.get(id);
				if (number === undefined) {
					number = ordered.push(id);
					numbers.set(id, number);
				}
				return paint.reference("[" + number + "]");
			});
			return refs.replace(/==(?=\S)([^=\n]*?\S)==/g, (match, inner: string, offset: number, whole: string) =>
				whole[offset - 1] === "\\" ? match : paint.highlight(inner));
		});
	});

	let result = output.join("\n");
	if (ordered.length) {
		const notes = ordered.map(id => `${paint.muted("[" + numbers.get(id) + "]")} ${definitions.get(id) ?? ""}`);
		result = result.replace(/\s+$/, "") + "\n\n---\n\n" + notes.join("  \n") + "\n";
	}
	return result;
}

function fenceOpen(line: string): Fence | undefined {
	const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
	return match ? { char: match[1][0], size: match[1].length } : undefined;
}

function fenceClosed(line: string, fence: Fence) {
	const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
	return !!match && match[1][0] === fence.char && match[1].length >= fence.size;
}

// Keep fenced blocks and inline code literal while styling the surrounding text.
function mapOutsideCode(line: string, transform: (text: string) => string) {
	let output = "";
	let start = 0;
	for (let i = 0; i < line.length;) {
		if (line[i] !== "`") {
			i++;
			continue;
		}
		let length = 1;
		while (line[i + length] === "`") length++;
		const close = closingBackticks(line, i + length, length);
		if (close < 0) {
			i += length;
			continue;
		}
		output += transform(line.slice(start, i)) + line.slice(i, close + length);
		i = start = close + length;
	}
	return output + transform(line.slice(start));
}

function closingBackticks(line: string, from: number, length: number) {
	for (let i = from; i < line.length;) {
		const at = line.indexOf("`", i);
		if (at < 0) return -1;
		let run = 1;
		while (line[at + run] === "`") run++;
		if (run === length) return at;
		i = at + run;
	}
	return -1;
}
