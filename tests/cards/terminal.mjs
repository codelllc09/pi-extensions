// Drive Pi's real CLI in a private PTY. No user settings, API credentials or live providers.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const here = dirname(fileURLToPath(import.meta.url));
const extension = resolve(here, "../../packages/pi-artifact-cards");

export function cliPath(args) {
	if (args.length === 2 && args[0] === "--cli") return realpathSync(args[1]);
	if (args.length) throw new Error("Usage: npm run test:cards [-- --cli PATH_TO_PI_JS]");
	const main = import.meta.resolve("@earendil-works/pi-coding-agent");
	const root = fileURLToPath(new URL("../", main));
	return resolve(root, JSON.parse(readFileSync(join(root, "package.json"), "utf8")).bin.pi);
}

export function sandbox(cli, extraEnv = {}) {
	const home = mkdtempSync(join(tmpdir(), "pi-cards-"));
	const cwd = join(home, "project");
	const agent = join(home, "agent");
	const logs = join(home, "sessions");
	const env = {
		HOME: home, USERPROFILE: home, TMPDIR: home, TMP: home, TEMP: home,
		APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home,
		PATH: process.env.PATH, LANG: "C.UTF-8", PI_CODING_AGENT_DIR: agent,
		PI_OFFLINE: "1", PI_HYPERLINKS: "1", PI_QUOTE_CLIPBOARD: "0",
		TERM_PROGRAM: "kitty", COLORTERM: "truecolor",
		TUI_TEST_SESSION: "cards" + home.slice(-6),
		...extraEnv,
	};
	for (const name of ["SystemRoot", "WINDIR", "ComSpec", "PATHEXT"]) {
		if (process.env[name]) env[name] = process.env[name];
	}
	for (const path of [cwd, agent, logs]) mkdirSync(path);
	// tui-test resolves the ConPTY cache via the Windows known folder under USERPROFILE.
	if (process.platform === "win32") mkdirSync(join(home, "AppData", "Local"), { recursive: true });
	writeFileSync(join(agent, "settings.json"), JSON.stringify({
		hideThinkingBlock: true, fullscreenCopyOnSelect: false, retry: { enabled: false },
	}));

	const options = { cwd, env, encoding: "utf8", stdio: "pipe", timeout: 25_000, windowsHide: true };
	const tui = (...args) => execFileSync("tui-test", args, options);
	const text = () => tui("text");
	const idle = () => tui("wait", "idle", "--timeout", "5000");
	const expectText = (value, ...opts) => tui("expect", "text", value, "--timeout", "12000", ...opts);
	const log = name => {
		const path = join(home, name);
		return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
	};
	let active = false;

	function install() {
		execFileSync(process.execPath, [cli, "install", extension, "--no-approve"], options);
		return JSON.parse(readFileSync(join(agent, "settings.json"), "utf8")).packages;
	}

	function start({ session, installed = false, mode = "fullscreen", extraExtensions = [], tools = "write,edit,codemode" } = {}) {
		stop();
		tui("run", "--cols", "112", "--rows", "104", "--cwd", cwd, "--",
			process.execPath, "--import", pathToFileURL(join(here, "opener.mjs")).href, cli,
			"--offline", "--no-approve", "--no-context-files", "--no-mcp",
			"--no-skills", "--no-prompt-templates", "--no-themes", "--tui-mode", mode,
			...(tools ? ["--tools", tools] : []), "-e", "builtin:codemode", "--session-dir", logs,
			...(installed ? [] : ["--no-extensions"]),
			...extraExtensions.flatMap(path => ["-e", path]),
			...(installed ? [] : ["-e", extension]),
			"-e", join(here, "provider.ts"), "--model", "local-cards/cards-fixture",
			...(session ? ["--session", session] : []));
		active = true;
		if (!session) expectText("cards-fixture");
	}

	function stop() {
		if (!active) return;
		tui("close");
		active = false;
	}

	async function until(check, message) {
		const deadline = Date.now() + 15_000;
		do {
			if (check()) return;
			await delay(40);
		} while (Date.now() < deadline);
		throw new Error(message);
	}

	function click(label, ...opts) {
		tui("click", "text", label, "--timeout", "12000", ...opts);
		idle();
	}

	function key(name) {
		tui("key", "press", name);
		idle();
	}

	return {
		home, cwd, logs, install, start, stop, tui, idle, text, expectText, click, key, log, until,
		versions: () => [execFileSync(process.execPath, [cli, "--version"], options).trim(), tui("--version").trim()],
		dispose() {
			try { stop(); } finally { rmSync(home, { recursive: true, force: true }); }
		},
	};
}
