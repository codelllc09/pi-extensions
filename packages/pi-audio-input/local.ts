/** Built-in recognizers. Listing them never loads a model or contacts a hub. */
import { existsSync } from "node:fs";
import { join } from "node:path";

export const localModels = [
	{ id: "paraformer-small", label: "Paraformer Small INT8 (zh + en)" },
	{ id: "whisper-small", label: "Whisper Small INT8" },
	{ id: "whisper-medium", label: "Whisper Medium INT8" },
] as const;
export type LocalModel = typeof localModels[number]["id"];
export const defaultLocal = localModels[0].id;
export const backendDir = join(import.meta.dirname, "backend");

export function installHint(id?: LocalModel, root = backendDir) {
	if (!id || id === defaultLocal) return;
	const files = ["model.bin", "config.json", "tokenizer.json", "vocabulary.txt"];
	if (!existsSync(join(root, ".venv/bin/python")) ||
		!files.every(file => existsSync(join(root, "model", id, file)))) {
		return "Run backend/setup.sh --" + id;
	}
}
