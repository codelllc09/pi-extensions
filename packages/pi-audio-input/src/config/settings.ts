/** User-only JSONC settings. Ctrl+S edits just the two top-level ASR fields. */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { defaultLocal, localModels, type LocalModel } from "./local.ts";
import { checkDefinitions, chunkConcurrency, modelId, selectService, type Definition, type Service } from "./providers.ts";

export interface Selection {
	provider?: string;
	model?: string;
}

export interface Settings extends Selection {
	providers?: Record<string, Definition>;
	maxConcurrentChunks?: number;
	mode?: string;
	waveform?: string;
	denoise?: string;
	preview?: string;
}

export function readSettings(): Settings {
	return parse(read(join(getAgentDir(), "audio-input.jsonc")));
}

export function resolveSelection({ provider, model }: Selection, providers?: Settings["providers"]):
	{ label: string; localModel?: LocalModel; service?: Service } {
	if (provider && provider !== "local") return selectService(provider, providers, model);
	const local = localModels.find(item => item.id === (model ?? defaultLocal));
	if (!local) throw new Error("Invalid local model in audio-input.jsonc.");
	return { label: local.label, localModel: local.id };
}

export function saveSelection(selection: Selection) {
	const root = getAgentDir();
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const path = join(root, "audio-input.jsonc");
	const file = existsSync(path) ? realpathSync(path) : path;
	// flock shares the open file description with the parent until closeSync.
	const lock = openSync(dirname(file), "r");
	try {
		const result = spawnSync("flock", ["-w", "1", "3"], { stdio: ["ignore", "ignore", "ignore", lock] });
		if (result.status !== 0) throw new Error("Cannot lock audio-input.jsonc. Check flock or retry.");
		const raw = read(file);
		const settings = parse(raw);
		resolveSelection(selection, settings.providers);
		const updated = updateSelection(raw, selection);
		const next = parse(updated);
		if (next.provider !== selection.provider || next.model !== selection.model) throw new Error("Invalid ASR selection.");
		if (updated === raw) return;
		const temporary = file + "." + randomUUID();
		try {
			writeFileSync(temporary, updated, { flag: "wx", mode: 0o600 });
			renameSync(temporary, file);
		} finally {
			rmSync(temporary, { force: true });
		}
	} finally {
		closeSync(lock);
	}
}

function read(file: string) {
	try {
		return readFileSync(file, "utf8").replace(/^\uFEFF/, "");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "{}\n";
		throw new Error("Cannot read audio-input.jsonc.");
	}
}

// Read positions from the original JSONC so comments and nested keys survive unchanged.
function updateSelection(raw: string, selection: Selection) {
	const tokens = [...raw.matchAll(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[{}\[\],:]/g)]
		.filter(m => !m[0].startsWith("/"));
	const additions = new Map(Object.entries({ provider: selection.provider, model: selection.model }));
	const edits: { at: number; length: number; value: string }[] = [];
	let depth = 0;
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i][0];
		if (token === "{" || token === "[") depth++;
		if (token === "}" || token === "]") depth--;
		if (depth !== 1 || token[0] !== '"' || tokens[i + 1]?.[0] !== ":") continue;
		const key = JSON.parse(token);
		if (!additions.has(key)) continue;
		const value = additions.get(key);
		additions.delete(key);
		if (value !== undefined) {
			const old = tokens[i + 2];
			edits.push({ at: old.index, length: old[0].length, value: JSON.stringify(value) });
		} else {
			// A previous comma may remain as a legal JSONC trailing comma.
			const end = tokens[i + 3][0] === "," ? i + 3 : i + 2;
			const first = tokens[i].index;
			const last = tokens[end].index + tokens[end][0].length;
			const line = raw.lastIndexOf("\n", first) + 1;
			const after = raw.indexOf("\n", last);
			if (after >= 0 && !raw.slice(line, first).trim() && !raw.slice(last, after).trim() &&
				!raw.slice(first, last).includes("/")) {
				edits.push({ at: line, length: after + 1 - line, value: "" });
			} else {
				for (const item of tokens.slice(i, end + 1)) edits.push({ at: item.index, length: item[0].length, value: "" });
			}
		}
	}
	for (const { at, length, value } of edits.reverse()) raw = raw.slice(0, at) + value + raw.slice(at + length);
	const lines = [...additions].filter(([, value]) => value !== undefined)
		.map(([key, value]) => `  "${key}": ${JSON.stringify(value)}`);
	if (!lines.length) return raw;
	const start = tokens[0].index + 1;
	const rest = raw.slice(start);
	const newline = raw.includes("\r\n") ? "\r\n" : "\n";
	const comma = tokens.length > 2 ? "," : "";
	return raw.slice(0, start) + newline + lines.join("," + newline) + comma + (rest.startsWith(newline) ? "" : newline) + rest;
}

function parse(raw: string): Settings {
	// Preserve quoted strings. Count keys before JSON.parse discards duplicates.
	const json = raw.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
		token => token.startsWith('"') ? token : " ");
	let keys = 0;
	const clean = json.replace(/"(?:\\.|[^"\\])*"(\s*:)?|,(?=\s*[}\]])/g, (token, colon) => {
		if (colon) keys++;
		return token === "," ? "" : token;
	});
	let settings;
	try {
		settings = JSON.parse(clean, function (key, value) {
			if (key && !Array.isArray(this)) keys--;
			return value;
		});
	} catch {
		throw new Error("Invalid audio-input.jsonc syntax.");
	}
	if (keys !== 0) throw new Error("Duplicate setting in audio-input.jsonc.");
	if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("Invalid audio-input.jsonc.");
	for (const [key, value] of Object.entries(settings)) {
		if (key === "providers") checkDefinitions(value);
		else if (key === "maxConcurrentChunks") chunkConcurrency(value);
		else if (!["provider", "model", "mode", "waveform", "denoise", "preview"].includes(key) ||
			typeof value !== "string" || !value.trim()) throw new Error("Invalid setting in audio-input.jsonc.");
	}
	if (settings.model && (!settings.provider || !modelId(settings.model))) throw new Error("Invalid model in audio-input.jsonc.");
	return settings;
}
