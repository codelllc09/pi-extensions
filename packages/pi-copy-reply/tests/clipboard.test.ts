import type { SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { beforeEach, expect, it, vi } from "vitest";
import register, { copyText } from "../copy-reply";

// Capture both clipboard routes. No test reads or writes the desktop clipboard.
const { native, spawn } = vi.hoisted(() => ({ native: vi.fn(), spawn: vi.fn() }));
vi.mock("@earendil-works/pi-tui", () => ({ getNativeClipboard: native }));
vi.mock("node:child_process", () => ({ spawn }));

const sample = "**中文** 🌱\r\n\r\n    'quoted' $(throw 'data')\n\tlast";

function writer(exitCode: number) {
	const child = new EventEmitter();
	const stdin = Object.assign(new EventEmitter(), {
		writableFinished: true,
		end: vi.fn(() => { child.emit("exit", exitCode); child.emit("close", exitCode); }),
	});
	return Object.assign(child, { stdin });
}

beforeEach(() => {
	native.mockReset();
	spawn.mockReset().mockImplementation(() => writer(1));
});

it("uses the native clipboard first on Windows", async () => {
	const setText = vi.fn();
	native.mockReturnValue({ setText });
	expect(await copyText(sample, "win32")).toBe(true);
	expect(setText).toHaveBeenCalledWith(sample);
	expect(spawn).not.toHaveBeenCalled();
});

it("pipes the reply to Windows PowerShell when the native write fails", async () => {
	native.mockReturnValue({ setText: vi.fn().mockRejectedValue(new Error("busy")) });
	const child = writer(0);
	spawn.mockReturnValue(child);
	expect(await copyText(sample, "win32")).toBe(true);
	expect(spawn).toHaveBeenCalledOnce();
	const [command, args, options] = spawn.mock.calls[0];
	expect(command).toBe("powershell.exe");
	expect(args).toContain("-NoProfile");
	expect(args).toContain("-NonInteractive");
	expect(args.at(-1)).toContain("Set-Clipboard -Value");
	expect(args.join(" ")).not.toContain(sample);
	expect(options).toMatchObject({ windowsHide: true, timeout: 5000 });
	expect(child.stdin.end).toHaveBeenCalledWith(sample, "utf8");
});

it("keeps the Linux writer order and stops after success", async () => {
	spawn.mockReturnValueOnce(writer(1)).mockReturnValue(writer(0));
	expect(await copyText(sample, "linux")).toBe(true);
	expect(await copyText(sample, "linux")).toBe(true);
	expect(spawn.mock.calls.map(([cmd, args]) => [cmd, ...args])).toEqual([
		["wl-copy"], ["xsel", "--clipboard", "--input"], ["wl-copy"],
	]);
});

it("falls back to xsel when wl-copy closes stdin during a reply", async () => {
	const first = writer(1);
	first.stdin.end.mockImplementation(() => {});
	const second = writer(0);
	spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
	const copied = copyText(sample, "linux");
	// The pipe error arrives after end() returns, outside the Promise executor.
	first.stdin.emit("error", new Error("EPIPE"));
	first.emit("exit", 1);
	first.emit("close", 1);
	expect(await copied).toBe(true);
	expect(spawn.mock.calls.map(([cmd]) => cmd)).toEqual(["wl-copy", "xsel"]);
	expect(second.stdin.end).toHaveBeenCalledWith(sample, "utf8");
});

it("handles a late pipe error after the last Linux writer exits", async () => {
	const last = writer(1);
	spawn.mockReturnValueOnce(writer(1)).mockReturnValueOnce(last);
	expect(await copyText(sample, "linux")).toBe(false);
	last.stdin.emit("error", new Error("EPIPE"));
});

it("does not report success when a Linux writer exits before the reply is flushed", async () => {
	const first = writer(0);
	first.stdin.writableFinished = false;
	spawn.mockReturnValueOnce(first).mockReturnValueOnce(writer(1));
	expect(await copyText(sample, "linux")).toBe(false);
	expect(spawn).toHaveBeenCalledTimes(2);
});

it("handles a broken input pipe even if the writer exits successfully", async () => {
	const child = writer(0);
	child.stdin.end.mockImplementation(() => {
		child.stdin.emit("error", new Error("EPIPE"));
		return child.emit("close", 0);
	});
	spawn.mockReturnValue(child);
	expect(await copyText(sample, "win32")).toBe(false);
	expect(spawn).toHaveBeenCalledOnce();
});

it("reports a missing PowerShell executable without starting Linux tools", async () => {
	const child = writer(0);
	child.stdin.end.mockImplementation(() => child.emit("error", new Error("ENOENT")));
	spawn.mockReturnValue(child);
	expect(await copyText(sample, "win32")).toBe(false);
	expect(spawn).toHaveBeenCalledOnce();
});

it("falls back on Windows even when loading the native helper throws", async () => {
	native.mockImplementation(() => { throw new Error("native helper unavailable"); });
	spawn.mockReturnValue(writer(0));
	expect(await copyText(sample, "win32")).toBe(true);
	expect(spawn.mock.calls[0][0]).toBe("powershell.exe");
});

it("reports a failed copy after all platform writers fail", async () => {
	const registerCommand = vi.fn();
	register({ registerCommand } as unknown as ExtensionAPI);
	const notify = vi.fn();
	const reply = { role: "assistant", content: [{ type: "text", text: sample }] };
	await registerCommand.mock.calls[0][1].handler("last", {
		sessionManager: { getBranch: () => [{ type: "message", message: reply }] },
		ui: { notify },
	});
	expect(spawn).toHaveBeenCalled();
	expect(notify).toHaveBeenCalledWith("Copy failed: could not write to the clipboard", "error");
});

it.runIf(process.platform === "win32")("round-trips long Unicode Markdown through Windows PowerShell", async () => {
	const real = await vi.importActual<typeof import("node:child_process")>("node:child_process");
	const text = sample.repeat(2000);
	let output = "";
	spawn.mockImplementationOnce((command: string, args: string[], options: SpawnOptions) => {
		// Replace the clipboard write while exercising the real process and stdin pipe.
		expect(command).toBe("powershell.exe");
		const script = args.at(-1)!.replace("Set-Clipboard", "Write-Sample");
		expect(script).not.toMatch(/Set-Clipboard/i);
		const capture = [
			"[Console]::InputEncoding = [Text.Encoding]::ASCII",
			"[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
			"function Write-Sample { param([string]$Value) [Console]::Write($Value) }",
			script,
		].join("; ");
		const child = real.spawn(command, [...args.slice(0, -1), capture], {
			...options, stdio: ["pipe", "pipe", "ignore"],
		});
		child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
		return child;
	});
	expect(await copyText(text)).toBe(true);
	expect(output).toBe(text);
});
