// Pi owns the transcript and routes file links. Only declared outputs get a card.
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { card, fileSize, shorten } from "./card.ts";
import { readFiles } from "./declarations.ts";
import { branchFiles, declarations, entryType, Transcript } from "./history.ts";

const instructions = [
	"When delivering files for the user to open or use, end the final reply with one standalone line per file:",
	':artifact[Short description]{path="ABSOLUTE_PATH"}',
	"Use verified absolute local paths, forward slashes on Windows and labels in the user's language.",
	"Omit [Short description] if it only repeats or translates the filename or format.",
	"Keep these lines outside lists and code blocks. Do not repeat the paths in prose.",
	"Skip source references, routine code edits, temporary and intermediate files.",
	"Omit the declarations when there are no deliverables.",
].join("\n");

export default function artifacts(pi: ExtensionAPI) {
	// Entry renderers lack the TUI mode. Capture Pi's live reference without leaving a widget.
	let tui: TUI | undefined;
	const transcript = new Transcript();
	const folds = new WeakMap<object, { expanded: boolean }>();
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		transcript.reset(ctx.sessionManager);
		const key = entryType + "-tui-mode";
		ctx.ui.setWidget(key, ui => {
			tui = ui;
			return { render: () => [], invalidate() {} };
		});
		ctx.ui.setWidget(key, undefined);
	});

	pi.on("before_agent_start", (event, ctx) => {
		if (ctx.mode === "tui") event.systemPromptOptions.sections.pi_artifacts = instructions;
	});

	pi.on("session_shutdown", () => transcript.reset());
	let finish = transcript.bind(pi);
	pi.on("message_start", ({ message }, ctx) => {
		if (ctx.mode === "tui" && message.role === "assistant") finish = transcript.bind(pi);
	});
	pi.on("message_end", ({ message }) => {
		if (message.role === "assistant") finish(message);
	});

	pi.on("turn_end", (event, ctx) => {
		const message = event.message;
		if (ctx.mode !== "tui" || event.outcome !== "completed" || event.toolResults.length) return;
		const files = readFiles(declarations(message));
		if (!files.length) return;
		return { entries: [...event.entries, { type: "custom", customType: entryType, data: files }] };
	});

	pi.registerEntryRenderer(entryType, (entry, _options, theme) => {
		// Pi rebuilds the component on tool expansion. Keep this card's state on its own.
		const fold = folds.get(entry) ?? { expanded: false };
		folds.set(entry, fold);
		const files = readFiles(entry.data);
		if (!files.length) return;
		return card(files, theme, tui?.mode === "fullscreen" ? fold : undefined);
	});

	pi.registerCommand("artifacts", {
		description: "Open a delivered file or folder, or copy its path",
		handler: async (_args, ctx) => chooseFile(ctx),
	});
}

async function chooseFile(ctx: ExtensionContext) {
	if (ctx.mode !== "tui") return;
	const files = branchFiles(ctx.sessionManager.getBranch());
	if (!files.length) return ctx.ui.notify("No files in this branch.", "info");

	const choices = files.map(file => shorten(file.path));
	const choice = choices.length === 1 ? choices[0] : await ctx.ui.select("Files · newest first", choices);
	if (!choice) return;
	const { path } = files[choices.indexOf(choice)];
	const action = await ctx.ui.select(choice, ["Open file", "Open folder", "Copy path"]);
	if (!action) return;
	try {
		if (action === "Copy path") {
			await copyToClipboard(path);
			ctx.ui.notify("Path copied.", "info");
		} else {
			if (action === "Open file" && fileSize(path) === undefined) {
				return ctx.ui.notify("File unavailable.", "warning");
			}
			const target = action === "Open folder" ? dirname(path) : path;
			if (action === "Open folder" && !statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
				return ctx.ui.notify("Folder unavailable.", "warning");
			}
			await openPath(target);
		}
	} catch (error) {
		ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
	}
}

// Hand a local URL to the OS only after the user picks an action. Never use a shell.
function openPath(path: string): Promise<void> {
	const url = pathToFileURL(path).href;
	const command = process.platform === "win32" ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open";
	const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: "ignore", windowsHide: true, detached: true });
		// Catch prompt failures, but some launchers live as long as the opened window.
		child.unref();
		const timeout = setTimeout(() => {
			child.off("exit", exited);
			resolve();
		}, 1000);
		function exited(code: number | null, signal: string | null) {
			clearTimeout(timeout);
			if (code === 0) resolve();
			else reject(new Error("Could not open target (" + command + " exited with " + (code ?? signal) + ")."));
		}
		child.once("exit", exited);
		child.once("error", error => {
			clearTimeout(timeout);
			reject(error);
		});
	});
}
