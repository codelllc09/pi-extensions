/** Selector and persistence use an isolated Pi user directory without real credentials. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { expectPrivate } from "./private.ts";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { choices, colorChoice, exactChoice, search } from "../src/ui/asr.ts";
import { getConfig } from "../src/config/config.ts";
import { backendDir, backendPython, setupCommand } from "../src/config/local.ts";
import { readSettings, saveSelection } from "../src/config/settings.ts";

let root: string;
let file: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pi-asr-test-"));
	file = join(root, "audio-input.jsonc");
	vi.stubEnv("PI_CODING_AGENT_DIR", root);
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

it("starts offline even with a Pi key and searches configured providers first without showing credentials", () => {
	const items = choices({}, getConfig({}), false, id => id === "zai-coding-cn" ? "key" : undefined);
	expect(items[0]).toMatchObject({ value: "local/paraformer-small", label: "✓★ local/paraformer-small" });
	expect(["Offline · Paraformer Small INT8 (zh + en)", "Offline · Run " + setupCommand]).toContain(items[0].description);
	expect(search(items, "glm")[0].selection.provider).toBe("zai-coding-cn");
	expect(exactChoice(items, "glm-asr-2512")).toBeUndefined();
	expect(exactChoice(items, "zai/glm-asr-2512")?.selection.provider).toBe("zai");
	expect(exactChoice(items, "local")?.selection).toEqual({});
	expect(exactChoice(items, "deepseek")?.selection.provider).toBe("deepseek");
	expect(existsSync(file)).toBe(false);
});

it("lists only the two Small models offline and keeps the saved model separate from session switches", async () => {
	const models = ["paraformer-small", "whisper-small"];
	const items = choices({}, getConfig({}), false, () => undefined);
	const local = items.filter(item => item.value.startsWith("local/"));
	expect(local.map(item => item.value)).toEqual(models.map(id => "local/" + id));
	expect(exactChoice(items, "local")).toBe(items[0]);
	for (const id of models) {
		const item = exactChoice(items, "local/" + id)!;
		expect(exactChoice(items, id)).toBe(item);
		expect(item.description).toContain("Offline");
		expect(item.configured).toBeUndefined();
	}
	const small = exactChoice(items, "whisper-small")!.selection;
	await saveSelection(small);
	expect(readSettings()).toEqual({ provider: "local", model: "whisper-small" });
	const saved = getConfig({});
	expect(saved).toMatchObject({ mode: "auto", transcriber: "Whisper Small INT8" });
	expect(saved.backend).toEqual([backendPython(), "-I", "-B", join(backendDir, "whisper_asr.py"),
		join(backendDir, "model", "whisper-small")]);
	const paraformer = getConfig({}, items[0].selection);
	expect(paraformer.localModel).toBe("paraformer-small");
	const switched = choices(readSettings(), paraformer, false, () => undefined);
	expect(switched[0].label).toBe("✓ local/paraformer-small");
	expect(switched[1].label).toBe("★ local/whisper-small");
	expect(getConfig({})).toEqual(saved);
	await expect(saveSelection({ provider: "local", model: "unknown" })).rejects.toThrow(/audio-input.jsonc/);
	expect(readSettings()).toEqual(small);
	await saveSelection(items[0].selection);
	expect(readSettings()).toEqual({});
});

it("checks each credential source without treating the saved model or OAuth login as a key", () => {
	vi.stubEnv("OPENAI_API_KEY", undefined);
	vi.stubEnv("MINIMAX_API_KEY", "  ");
	vi.stubEnv("PI_AUDIO_TEST_SECRET", "private-value");
	vi.stubEnv("PI_AUDIO_TEST_MISSING", undefined);
	const items = choices({
		provider: "openai",
		providers: {
			deepseek: { apiKey: "$PI_AUDIO_TEST_MISSING" },
			"minimax-cn": { apiKey: "${PI_AUDIO_TEST_SECRET}" },
			google: { apiKey: "example", project: "$PI_AUDIO_TEST_MISSING" },
			xfyun: { apiKey: "example", appId: "app", apiSecret: "$PI_AUDIO_TEST_SECRET" },
			"cloudflare-workers-ai": { accountId: "$PI_AUDIO_TEST_MISSING" },
			azure: { apiKey: "example", region: "eastus" },
		},
	}, getConfig({}), true, id => id === "openai" ? "oauth" : id === "minimax" ? undefined : "key");
	for (const id of ["openai", "minimax", "deepseek", "google", "cloudflare-workers-ai"]) {
		expect(exactChoice(items, id === "minimax" ? "minimax/asr-1.0" : id)?.configured, id).toBe(false);
	}
	for (const id of ["minimax-cn", "zai", "azure", "xfyun"]) {
		expect(exactChoice(items, id)?.configured, id).toBe(true);
	}
	for (const id of ["local", "custom"]) expect(exactChoice(items, id)?.configured).toBeUndefined();
	expect(JSON.stringify(items)).not.toContain("private-value");
});

it("colors provider and model names only after search, keeping IDs and offline labels plain", () => {
	vi.stubEnv("OPENAI_API_KEY", undefined);
	const items = choices({}, getConfig({}), false, id => id === "minimax-cn" ? "key" : undefined);
	const theme = { fg: (tone: string, text: string) => "[" + tone + "]" + text };
	const local = exactChoice(items, "local")!;
	expect(colorChoice(local, theme)).toBe(local);
	for (const [id, tone] of [["minimax-cn", "success"], ["openai", "error"]]) {
		const raw = exactChoice(items, id)!;
		const item = colorChoice(raw, theme);
		expect(item.label).toBe("[" + tone + "]" + id);
		expect(item.description).toContain("[" + tone + "]" + raw.selection.model);
		expect(item.value).toBe(raw.value);
		expect(item.selection).toEqual(raw.selection);
		expect(raw.label).toBe(id);
	}
});

it("offers the configured MiniMax region before a bare international ID without a key", () => {
	vi.stubEnv("MINIMAX_API_KEY", undefined);
	const items = choices({}, getConfig({}), false, id => id === "minimax-cn" ? "key" : undefined);
	expect(exactChoice(items, "minimax")).toBeUndefined();
	const [first, second] = search(items, "minimax");
	expect(first).toBe(exactChoice(items, "minimax-cn"));
	expect(first.description).toContain("Pi API key · MiniMax CN");
	expect(second).toBe(exactChoice(items, "minimax/asr-1.0"));
	expect(second.description).toContain("API key required · MiniMax International");
	const international = choices({}, getConfig({}), false, id => id === "minimax" ? "key" : undefined);
	expect(exactChoice(international, "minimax")?.selection.provider).toBe("minimax");
});

it("offers every custom model and avoids guessing when a provider has several", () => {
	const settings = { providers: { studio: {
		api: "openai-transcriptions" as const, apiKey: "private-key", baseUrl: "https://example.invalid/v1",
		models: [{ id: "one", name: "Studio One" }, { id: "speech/two" }],
	} } };
	const items = choices(settings, getConfig({}), false, () => undefined);
	expect(exactChoice(items, "studio")).toBeUndefined();
	expect(exactChoice(items, "studio/speech/two")?.selection).toEqual({ provider: "studio", model: "speech/two" });
	expect(exactChoice(items, "studio/one")?.description).toContain("Studio One");
	expect(JSON.stringify(items)).not.toContain("private-key");
	expect(search(items, "studio").filter(i => i.selection.provider === "studio")).toHaveLength(2);
});

it("keeps temporary choices separate from the saved default and restores local auto mode", async () => {
	const glm = { provider: "zai-coding-cn", model: "glm-asr-2512" };
	await saveSelection(glm);
	expectPrivate(file);
	expect(readSettings()).toEqual(glm);
	expect(getConfig({})).toMatchObject({ backend: glm, mode: "manual" });
	expect(getConfig({}, {})).toMatchObject({ mode: "auto" });
	expect(readSettings()).toEqual(glm);
	await saveSelection({ provider: "deepseek" });
	expect(readSettings()).toEqual({ provider: "deepseek" });
	await saveSelection({});
	expect(readSettings()).toEqual({});
	expect(getConfig({}).backend).toBeInstanceOf(Array);
	expect(readdirSync(root)).toEqual(["audio-input.jsonc"]);
});

it("keeps comments, nested fields and concurrent configuration changes on each save", async () => {
	const template = readFileSync(resolve(import.meta.dirname, "../audio-input.jsonc"), "utf8");
	writeFileSync(file, template);
	await saveSelection({ provider: "minimax-cn", model: "asr-1.0" });
	expect(readSettings().provider).toBe("minimax-cn");
	const updated = readFileSync(file, "utf8").replace('// "waveform": "dots"', '"waveform": "bars"');
	writeFileSync(file, updated);
	await saveSelection({});
	expect(readFileSync(file, "utf8")).toEqual(template.replace('// "waveform": "dots"', '"waveform": "bars"'));
	const nested = '"providers":{"deepseek":{"apiKey":"x//y,}/*keep*/"}}';
	writeFileSync(file, '{"provider" /*keep 1*/ : "deepseek", ' + nested + ', "mode":"manual"}');
	await saveSelection({ provider: "qwen", model: "qwen3-asr-flash" });
	await saveSelection({});
	expect(readSettings()).toEqual({ providers: { deepseek: { apiKey: "x//y,}/*keep*/" } }, mode: "manual" });
	expect(readFileSync(file, "utf8")).toContain(nested);
	expect(readFileSync(file, "utf8")).toContain("/*keep 1*/");
});

it("reads BOM-prefixed CRLF settings and writes updates in CRLF", async () => {
	writeFileSync(file, '\uFEFF{\r\n  // keep\r\n  "mode": "manual"\r\n}\r\n');
	expect(readSettings()).toEqual({ mode: "manual" });
	await saveSelection({ provider: "deepseek" });
	expect(readSettings()).toEqual({ mode: "manual", provider: "deepseek" });
	expect(readFileSync(file, "utf8")).toContain("\r\n");
});

it("does not write on timeout and reads fresh settings after the lock owner dies", async () => {
	const module = new URL("../src/config/lock.ts", import.meta.url).href;
	const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
		import { withSettingsLock } from ${JSON.stringify(module)};
		import { writeSync } from "node:fs";
		await withSettingsLock(process.argv[1], () => {
			writeSync(1, "locked");
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
		});
	`, "--", root], { stdio: ["ignore", "pipe", "inherit"] });
	const closed = once(child, "close");
	try {
		await Promise.race([once(child.stdout, "data"), closed.then(() => { throw new Error("Lock owner exited."); })]);
		await expect(saveSelection({ provider: "deepseek" })).rejects.toThrow(/Cannot lock/);
		expect(readdirSync(root)).toEqual([]);
		writeFileSync(file, '{"waveform":"bars"}');
	} finally {
		child.kill();
		await closed;
	}
	await saveSelection({ provider: "deepseek" });
	expect(readSettings()).toEqual({ waveform: "bars", provider: "deepseek" });
});

it("leaves settings untouched when a session closes before saving", async () => {
	const controller = new AbortController();
	controller.abort();
	await expect(saveSelection({ provider: "deepseek" }, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
	expect(existsSync(file)).toBe(false);
});

it("never overwrites malformed settings or a provider removed while the picker was open", async () => {
	for (const raw of ["{", '{"provider":"deepseek","provider":"google"}', '{"mode":"manual"}']) {
		writeFileSync(file, raw);
		await expect(saveSelection({ provider: "gone" })).rejects.toThrow(/audio-input.jsonc/);
		expect(readFileSync(file, "utf8")).toEqual(raw);
	}
});
