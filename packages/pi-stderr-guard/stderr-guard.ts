/**
 * stderr-guard — flag read-only inspection commands that discard stderr
 *
 * "Empty output" and "an error that was thrown away" look identical in a tool
 * result. When a model concludes "the directory is empty / the file does not
 * exist / there is no second copy" from such output, the evidence itself may be
 * wrong. This extension never blocks a command; it appends one factual line to
 * the result: stderr was discarded, so empty does not mean absent.
 *
 * Fires when all of these hold:
 *   - the tool is bash (nested codemode calls included)
 *   - some segment of the command starts with a read-only inspection command
 *     (ls / stat / test / find / grep / ... plus git's read-only subcommands)
 *   - the command contains `2>/dev/null` or `2>&-` (`2>&1` keeps stderr, so it
 *     does not count)
 *
 * Killswitch: PI_STDERR_GUARD=off
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Read-only inspection commands (first word). git is handled by subcommand. */
export const INSPECT = new Set([
	"ls", "ll", "la", "cat", "stat", "readlink", "realpath", "file", "test", "[", "[[",
	"find", "grep", "egrep", "fgrep", "rg", "ag", "wc", "head", "tail", "du", "df", "tree",
	"which", "type", "whereis", "diff", "cmp", "md5sum", "sha1sum", "sha256sum", "jq", "yq",
	"column", "basename", "dirname", "size",
]);

export const GIT_READONLY = new Set([
	"status", "log", "rev-parse", "ls-files", "show", "diff", "cat-file", "branch",
	"remote", "config", "describe", "merge-base",
]);

export const NOTE =
	"[stderr-guard] This command discarded stderr (2>/dev/null): an empty output may mean " +
	"\"missing / not permitted\" rather than \"empty\". To confirm, drop the redirect or use " +
	"ls -la / stat / readlink -f.";

/** Whether a shell command is a read-only inspection that throws stderr away. */
export function shouldWarn(command: string, platform = process.platform): boolean {
	if (!/\s2>(\/dev\/null|&-)/.test(command)) return false;
	// Git Bash accepts quoted Windows paths. Keep spaces in executable names
	// and git -C directories from splitting one argument into several words.
	if (platform === "win32") {
		command = command.replace(/"[^"]*"|'[^']*'/g, arg => arg.slice(1, -1).replace(/[\s;&|]/g, "_"));
	}
	const segments = command.split(/\n|&&|\|\||;|&|\|/);
	for (const raw of segments) {
		// Skip env assignments, common prefixes and shell keywords, then take the first word.
		const m = raw
			.replace(/^\s*[{(]+/, "")
			.match(/^\s*(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*(?:(?:sudo|nice|command|env|nohup|time|timeout(?:\s+-?\S+)?|do|then|else|elif|if|while|until|!)\s+)*([^\s]+)/);
		if (!m) continue;
		const word = platform === "win32"
			? m[1].replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase()
			: m[1].replace(/^.*\//, "");
		if (INSPECT.has(word)) return true;
		if (word === "git") {
			const sub = raw.slice(raw.indexOf(m[1]) + m[1].length).match(/^\s+(?:-C\s+\S+\s+|--\S+\s+)*([a-z-]+)/);
			if (sub && GIT_READONLY.has(sub[1])) return true;
		}
	}
	return false;
}

export default function (pi: ExtensionAPI) {
	if (process.env.PI_STDERR_GUARD === "off") return;

	pi.on("tool_result", async (event) => {
		if (event.toolName !== "bash") return;
		const input = event.input as { command?: string } | undefined;
		const command = input?.command;
		if (typeof command !== "string" || !shouldWarn(command)) return;

		const content = Array.isArray(event.content) ? event.content : [];
		const already = content.some((c) => c.type === "text" && typeof c.text === "string" && c.text.includes("[stderr-guard]"));
		if (already) return;

		// Keep structured content in sync so codemode scripts see the note too.
		const sc = event.structuredContent as { output?: unknown } | undefined;
		let structuredContent = event.structuredContent;
		if (sc && typeof sc.output === "string" && !sc.output.includes("[stderr-guard]")) {
			structuredContent = { ...sc, output: sc.output + (sc.output.endsWith("\n") ? "" : "\n") + NOTE };
		}
		return { content: [...content, { type: "text" as const, text: NOTE }], structuredContent };
	});
}
