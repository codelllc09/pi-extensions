/** Built-in recognizers. Listing them never loads a model or contacts a hub. */
import { existsSync } from "node:fs";
import { join } from "node:path";

export const localModels = [
	{ id: "paraformer-small", label: "Paraformer Small INT8 (zh + en)" },
	{ id: "whisper-small", label: "Whisper Small INT8" },
] as const;
export type LocalModel = typeof localModels[number]["id"];
export const defaultLocal = localModels[0].id;
export const backendDir = join(import.meta.dirname, "..", "..", "backend");

export const setupCommand = process.platform === "win32" ? "uv run --managed-python backend/setup.py" : "backend/setup.sh";

export function backendPython(root = backendDir) {
	return process.platform === "win32" ? join(root, ".venv", "Scripts", "python.exe") : join(root, ".venv", "bin", "python");
}

export function installHint(id?: LocalModel, root = backendDir) {
	if (!id) return;
	const files = id === defaultLocal
		? ["tokens.txt", "model.int8.onnx"]
		: ["model.bin", "config.json", "tokenizer.json", "vocabulary.txt"];
	if (!existsSync(backendPython(root)) ||
		!files.every(file => existsSync(join(root, "model", id, file)))) {
		return "Run " + setupCommand + (id === defaultLocal ? "" : " --" + id);
	}
}
