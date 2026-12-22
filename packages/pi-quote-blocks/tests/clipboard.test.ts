import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { clipboardCandidates } from "../quote-blocks";

const [reader] = clipboardCandidates("win32");
const script = reader.args.at(-1)!;

it("requests raw text and emits UTF-8 without adding a newline", () => {
	expect(reader.cmd).toBe("powershell.exe");
	expect(reader.args).toContain("-NonInteractive");
	expect(script).toContain("[Console]::OutputEncoding");
	expect(script).toContain("UTF8Encoding");
	expect(script).toContain("[Console]::Write((Get-Clipboard -Raw))");
});

it.runIf(process.platform === "win32")("round-trips Unicode through a legacy PowerShell pipe", () => {
	const sample = "**中文** · 🌱\r\n    const text = 1";
	// Replace the input before execution so the test never opens the desktop clipboard.
	const fixture = script.replace("Get-Clipboard -Raw", `'${sample}'`);
	expect(fixture).not.toMatch(/Get-Clipboard/i);
	const command = "[Console]::OutputEncoding = [Text.Encoding]::ASCII; " + fixture;
	const text = execFileSync(reader.cmd, [...reader.args.slice(0, -1), command], {
		encoding: "utf8", windowsHide: true, timeout: 5000,
	});
	expect(text).toBe(sample);
});
