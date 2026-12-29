import { join } from "node:path";
import { expect, it } from "vitest";
import { piCommand, tabCommand, terminal } from "../terminal.ts";

const cwd = process.cwd();
const agent = join(cwd, "agent");
const logs = join(cwd, "会话 files");
const command = [join(cwd, "node.exe"), join(cwd, "cli.js"), "--session", join(logs, "a & b.jsonl")];

it("addresses the originating Kitty window, WezTerm pane zero and Ghostty surface", () => {
	const kitty = terminal({ KITTY_WINDOW_ID: "12" }, "linux")!;
	const wez = terminal({ TERM_PROGRAM: "WezTerm", WEZTERM_PANE: "0", KITTY_WINDOW_ID: "1" }, "linux")!;
	const ghost = terminal({ TERM_PROGRAM: "ghostty", GHOSTTY_SURFACE_ID: "0xf123456789abcdef" }, "linux")!;
	const launch = tabCommand(kitty, cwd, command, {})!;
	expect(launch).toContain("--match=window_id:12");
	expect(launch).toContain("--source-window=id:12");
	expect(launch).toContain("--no-response");
	expect(launch.slice(-command.length)).toEqual(command);
	expect(tabCommand(wez, cwd, command, {})).toEqual([
		"wezterm", "cli", "--no-auto-start", "spawn", "--pane-id", "0", "--cwd", cwd, "--", ...command,
	]);
	expect(tabCommand(ghost, cwd, command, { GHOSTTY_BIN_DIR: cwd })).toEqual([
		join(cwd, "ghostty"), "+new-tab", "--surface-id=0xf123456789abcdef", "--working-directory=" + cwd, "-e", ...command,
	]);
});

it("opens a Windows Terminal tab without a shell and rejects extra WT commands", () => {
	const wt = terminal({ WT_SESSION: "id" }, "win32")!;
	expect(tabCommand(wt, cwd, command, {})).toEqual([
		"wt.exe", "-w", "0", "new-tab", "--title", "Pi · Fork", "--suppressApplicationTitle",
		"--startingDirectory", cwd, ...command,
	]);
	expect(tabCommand(wt, cwd + ";other", command, {})).toBeUndefined();
	expect(tabCommand(wt, cwd, [...command, "a;b"], {})).toBeUndefined();
	expect(terminal({ WT_SESSION: "id", TERM_PROGRAM: "WezTerm", WEZTERM_PANE: "2" }, "win32")?.name).toBe("WezTerm");
	expect(terminal({ WT_SESSION: "id", TERM_PROGRAM: "vscode" }, "win32")).toBeUndefined();
});

it("leaves unsupported, nested, remote and opted-out terminals in place", () => {
	for (const env of [
		{}, { TERM_PROGRAM: "ghostty" }, { TERM_PROGRAM: "ghostty", GHOSTTY_SURFACE_ID: "oops" },
		{ TERM_PROGRAM: "WezTerm" }, { TERM_PROGRAM: "WezTerm", WEZTERM_PANE: "-1" }, { KITTY_WINDOW_ID: "1 or all" },
		{ KITTY_WINDOW_ID: "1", TERM: "alacritty" }, { ALACRITTY_SOCKET: "sock", KITTY_WINDOW_ID: "1" },
		{ WT_SESSION: "id" }, { KITTY_WINDOW_ID: "1", TERM_PROGRAM: "vscode" },
	]) expect(terminal(env, "linux")).toBeUndefined();
	for (const key of ["SSH_TTY", "SSH_CONNECTION", "STY", "TMUX", "ZELLIJ", "PI_REPLY_FORK"]) {
		const env = { [key]: "current", KITTY_WINDOW_ID: "7", WT_SESSION: "id" };
		expect(terminal(env, "linux")).toBeUndefined();
		expect(terminal(env, "win32")).toBeUndefined();
	}
	expect(terminal({ KITTY_WINDOW_ID: "1" }, "darwin")).toBeUndefined();
});

it("keeps Pi's resume restrictions without repeating old selectors, credentials or user input", () => {
	const [node, cli] = command;
	const flags = ["--no-approve", "--no-tools", "--no-extensions", "-e", join(cwd, "local extension"), "--no-mcp"];
	const argv = [node, cli, "--session", "old", "--api-key", "omit", "--offline", ...flags, "--", "question", "-e", "ignored"];
	expect(piCommand(argv, cwd, agent, logs, node)).toEqual([
		node, cli, "--agent-dir", agent, "--session-dir", logs, "--tui-mode", "fullscreen", "--offline", ...flags,
	]);
	expect(piCommand(argv, join(cwd, "elsewhere"), agent, logs, node)).toBeUndefined();
	expect(piCommand([node, "cli.js"], cwd, agent, logs, node)).toBeUndefined();
	expect(piCommand([node, join(cwd, "editor.js")], cwd, agent, logs, node)).toBeUndefined();
	expect(piCommand(argv, cwd, agent, logs, "editor")).toBeUndefined();
});
