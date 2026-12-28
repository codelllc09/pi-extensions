import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import artifacts from "../artifacts.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("@earendil-works/pi-coding-agent", () => ({ copyToClipboard: vi.fn() }));

let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-open-"));
	file = join(dir, "手冊 #1% (draft).md");
	writeFileSync(file, "demo");
	spawn.mockReset();
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(dir, { recursive: true, force: true });
});

function launch(path: string, action = "Open file") {
	const registerCommand = vi.fn();
	artifacts({
		registerCommand, on: vi.fn(), registerMarkdownTransformer: vi.fn(), registerEntryRenderer: vi.fn(),
	} as unknown as ExtensionAPI);
	const entry = { type: "custom", customType: "pi-artifacts", data: [{ path, label: "" }] };
	const notify = vi.fn();
	const pending = registerCommand.mock.calls[0][1].handler("", {
		mode: "tui", sessionManager: { getBranch: () => [entry] },
		ui: { select: async () => action, notify },
	});
	return { notify, pending };
}

function launcher(outcome: Error | number | "running") {
	const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
	spawn.mockImplementationOnce(() => {
		Promise.resolve().then(() => {
			if (outcome instanceof Error) child.emit("error", outcome);
			else {
				child.emit("spawn");
				if (typeof outcome === "number") child.emit("exit", outcome, null);
			}
		});
		return child;
	});
	return child;
}

it("checks both missing files and missing parent directories before opening", async () => {
	for (const action of ["Open file", "Open folder"]) {
		const { pending, notify } = launch(join(dir, "gone", "report.pdf"), action);
		await pending;
		expect(notify).toHaveBeenCalledWith(expect.stringMatching(/unavailable/i), "warning");
	}
	expect(spawn).not.toHaveBeenCalled();
});

it("opens an encoded local URL and still opens an existing folder after file removal", async () => {
	for (const action of ["Open file", "Open folder"]) {
		launcher(0);
		const { pending, notify } = launch(action === "Open file" ? file : join(dir, "gone"), action);
		await pending;
		const target = action === "Open file" ? file : dir;
		const [, args, options] = spawn.mock.calls.at(-1)!;
		expect(args.at(-1)).toBe(pathToFileURL(target).href);
		expect(options.shell).toBeFalsy();
		expect(notify).not.toHaveBeenCalled();
	}
});

it.each([3, new Error("missing launcher")])("reports an immediate launcher failure (%s)", async outcome => {
	launcher(outcome);
	const { pending, notify } = launch(file);
	await pending;
	expect(notify).toHaveBeenCalledWith(expect.stringMatching(/3|missing launcher/), "error");
});

it("does not wait for long-lived apps or report their eventual exit", async () => {
	vi.useFakeTimers();
	const child = launcher("running");
	const { pending, notify } = launch(file);
	await vi.advanceTimersByTimeAsync(2500);
	await pending;
	expect(child.unref).toHaveBeenCalled();
	child.emit("exit", 3, null);
	expect(notify).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});
