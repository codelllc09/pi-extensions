import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { confirmTab, launch, saveFork } from "../open-tab.ts";
import { entryType, forkPoint, type Message } from "../reply.ts";

it("branches a real session through the selected reply and Files without moving the parent", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi fork 测试-"));
	try {
		const parent = SessionManager.create(dir, dir);
		const id = parent.getSessionId();
		parent.appendMessage({ role: "user", content: "First", timestamp: 1 });
		parent.appendMessage({
			role: "assistant", content: [{ type: "text", text: "First answer" }], timestamp: 2, stopReason: "stop",
		} as Extract<Message, { role: "assistant" }>);
		const bar = parent.appendCustomEntry(entryType);
		const files = parent.appendCustomEntry("pi-artifacts");
		const last = parent.appendMessage({ role: "user", content: "Later", timestamp: 3 });
		const source = parent.getSessionFile()!;
		const before = readFileSync(source);
		expect(() => saveFork(source, randomUUID(), dir, dir, files)).toThrow("changed");
		expect(() => saveFork(source, id, dir, dir, "unknown")).toThrow();
		expect(readdirSync(dir)).toHaveLength(1);

		const end = forkPoint(parent.getBranch(), bar)!;
		const fork = saveFork(source, id, dir, dir, end);
		const child = SessionManager.open(fork.file, dir, dir);
		expect(child.getHeader()?.parentSession).toBe(source);
		expect(child.getSessionId()).toBe(fork.id);
		expect(fork.id).not.toBe(id);
		expect(child.getLeafId()).toBe(files);
		expect(child.getEntry(last)).toBeUndefined();
		child.appendMessage({ role: "user", content: "Independent", timestamp: 4 });
		expect(parent.getSessionId()).toBe(id);
		expect(parent.getLeafId()).toBe(last);
		expect(readFileSync(source)).toEqual(before);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

const local = it.runIf(process.platform === "linux" || process.platform === "win32");
const launcher = [process.execPath, "--version"];

local("does not report a tab when only the launcher exited successfully", async () => {
	const signal = new AbortController().signal;
	const pending = launch(launcher, randomUUID(), signal, 300);
	confirmTab(randomUUID());
	await expect(pending).rejects.toThrow("did not confirm");
	await expect(launch([join(tmpdir(), randomUUID())], randomUUID(), signal)).rejects.toThrow("Could not start");
	await expect(launch([process.execPath, "-e", "process.exit(1)"], randomUUID(), signal)).rejects.toThrow("request failed");
});

local("matches concurrent Pi startups to their own sessions and releases cancelled listeners", async () => {
	const a = randomUUID();
	const b = randomUUID();
	const first = new AbortController();
	const second = new AbortController();
	const openingA = launch(launcher, a, first.signal);
	const openingB = launch(launcher, b, second.signal);
	confirmTab(b);
	await expect(openingB).resolves.toBeUndefined();
	first.abort();
	await expect(openingA).rejects.toThrow("Session closed");
	const retry = launch(launcher, a, second.signal);
	confirmTab(a);
	await expect(retry).resolves.toBeUndefined();
	await expect(launch(launcher, b, first.signal)).rejects.toThrow();
});
