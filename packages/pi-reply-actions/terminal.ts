// Identify the terminal that owns this Pi window. Never guess from installed binaries.
import { basename, isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "@earendil-works/pi-coding-agent";

export type Target =
	| { name: "Kitty"; window: string }
	| { name: "WezTerm"; pane: string }
	| { name: "Ghostty"; surface: string }
	| { name: "Windows Terminal" };

export function terminal(env: NodeJS.ProcessEnv, platform = process.platform): Target | undefined {
	if (platform !== "linux" && platform !== "win32") return;
	if (env.PI_REPLY_FORK === "current" || env.TMUX || env.STY || env.ZELLIJ || env.SSH_TTY || env.SSH_CONNECTION) return;
	const program = env.TERM_PROGRAM?.toLowerCase();
	if (program === "alacritty" || env.TERM === "alacritty" || env.ALACRITTY_SOCKET || env.ALACRITTY_WINDOW_ID) return;
	if (program === "wezterm" && env.WEZTERM_PANE && /^\d+$/.test(env.WEZTERM_PANE)) {
		return { name: "WezTerm", pane: env.WEZTERM_PANE };
	}
	if (platform === "win32") {
		if (env.WT_SESSION && (!program || program === "windows_terminal")) return { name: "Windows Terminal" };
		return;
	}
	// Ghostty GTK 1.4 introduced +new-tab and the originating surface ID.
	if (program === "ghostty" && env.GHOSTTY_SURFACE_ID && /^0x[\da-f]+$/i.test(env.GHOSTTY_SURFACE_ID)) {
		return { name: "Ghostty", surface: env.GHOSTTY_SURFACE_ID };
	}
	if ((!program || program === "kitty") && env.KITTY_WINDOW_ID && /^\d+$/.test(env.KITTY_WINDOW_ID)) {
		return { name: "Kitty", window: env.KITTY_WINDOW_ID };
	}
}

// Reuse Pi's resource and tool restrictions, excluding prompts, credentials and session selectors.
export function piCommand(argv: string[], cwd: string, agentDir: string, sessionDir: string, exec = process.execPath) {
	const node = /^node(?:\.exe)?$/i.test(basename(exec));
	// Don't restart an unrelated application embedding the Pi SDK.
	if (node && (!argv[1] || !isAbsolute(argv[1]) || !/^(pi|cli\.[cm]?js)$/i.test(basename(argv[1])))) return;
	if (!node && !/^pi(?:\.exe)?$/i.test(basename(exec))) return;
	const parsed = parseArgs(argv.slice(2));
	const flags = parsed.resumeFlags;
	if (!flags || (flags.length && resolve(cwd) !== process.cwd())) return;
	const command = node ? [exec, argv[1]] : [exec];
	command.push("--agent-dir", agentDir, "--session-dir", sessionDir, "--tui-mode", "fullscreen");
	if (parsed.offline) command.push("--offline");
	return [...command, ...flags];
}

// Pass argv directly. In particular wt treats a semicolon as a second command, even inside an argument.
export function tabCommand(target: Target, cwd: string, command: string[], env: NodeJS.ProcessEnv) {
	switch (target.name) {
		case "Kitty":
			// Pi owns stdin. Only wait for the child Pi, never read a reply from the terminal.
			return ["kitten", "@", "launch", "--no-response", "--type=tab", "--location=after",
				"--match=window_id:" + target.window,
				"--source-window=id:" + target.window, "--add-to-session=.", "--tab-title=Pi · Fork", "--cwd", cwd, ...command];
		case "WezTerm":
			return ["wezterm", "cli", "--no-auto-start", "spawn", "--pane-id", target.pane, "--cwd", cwd, "--", ...command];
		case "Ghostty": {
			const bin = env.GHOSTTY_BIN_DIR;
			return [bin && isAbsolute(bin) ? join(bin, "ghostty") : "ghostty", "+new-tab",
				"--surface-id=" + target.surface, "--working-directory=" + cwd, "-e", ...command];
		}
		case "Windows Terminal":
			if ([cwd, ...command].some(arg => arg.includes(";"))) return;
			return ["wt.exe", "-w", "0", "new-tab", "--title", "Pi · Fork", "--suppressApplicationTitle",
				"--startingDirectory", cwd, ...command];
	}
}
