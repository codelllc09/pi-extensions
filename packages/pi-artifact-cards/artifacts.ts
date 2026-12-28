// Only explicit deliveries in completed assistant replies become Files cards.
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { copyToClipboard, type ExtensionAPI, type ExtensionContext, type SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { card, fileSize, shorten, type Clicks } from "./card.ts";
import { FileBadges } from "./badges.ts";
import { readFiles } from "./declarations.ts";
import { branchFiles, declarations, entryType, Transcript } from "./history.ts";

const instructions = [
	"Mark only final deliverables the user should open or use, such as reports, slides, images or HTML previews.",
	"Skip routine code edits, source references, temporary and intermediate files.",
	"Include code only when the user asked for the file itself, such as a standalone script.",
	"At the end of the final reply, put each delivery on its own line outside lists and code blocks:",
	':artifact[Short description]{path="ABSOLUTE_PATH"}',
	"Use verified absolute local paths and forward slashes on Windows. Do not repeat paths in prose.",
	"Describe purpose in the user's language. Leave out status words like new or modified.",
	"Omit [Short description] if redundant. Omit declarations when there are no deliverables.",
].join("\n");

export default function artifacts(pi: ExtensionAPI) {
	// Entry renderers lack the TUI mode. Capture Pi's live reference without leaving a widget.
	let tui: TUI | undefined;
	const transcript = new Transcript();
	let clicks: Clicks = {};
	let run: { session: ExtensionContext["sessionManager"]; badges: FileBadges } | undefined;
	let pendingReply: string | undefined;
	const folds = new WeakMap<object, { expanded: boolean }>();

	function reset(ctx?: ExtensionContext) {
		run = undefined;
		pendingReply = undefined;
		tui = undefined;
		clicks = {};
		transcript.reset(ctx?.mode === "tui" ? ctx.sessionManager : undefined);
	}

	pi.on("session_start", (_event, ctx) => {
		reset(ctx);
		if (ctx.mode !== "tui") return;
		const key = entryType + "-tui-mode";
		ctx.ui.setWidget(key, ui => {
			tui = ui;
			return { render: () => [], invalidate() {} };
		});
		ctx.ui.setWidget(key, undefined);
	});

	pi.on("session_shutdown", () => reset());

	pi.on("before_agent_start", (event, ctx) => {
		run = undefined;
		if (ctx.mode !== "tui") return;
		event.systemPromptOptions.sections.pi_artifacts = instructions;
		run = { session: ctx.sessionManager, badges: new FileBadges(ctx.cwd) };
	});

	function badges(ctx: ExtensionContext) {
		return run && run.session === ctx.sessionManager ? run.badges : undefined;
	}

	pi.on("tool_call", (event, ctx) => {
		if (event.toolName === "edit" || event.toolName === "write") {
			badges(ctx)?.begin(event.toolCallId, event.input.path, event.toolName);
		}
	});
	pi.on("tool_result", (event, ctx) => {
		if (event.toolName === "edit" || event.toolName === "write") {
			badges(ctx)?.confirm(event.toolCallId, event.input.path, event.toolName, event.input.content);
		}
	});
	pi.on("tool_execution_end", (event, ctx) => {
		if (event.toolName === "edit" || event.toolName === "write") {
			badges(ctx)?.finish(event.toolCallId, event.isError, event.toolName);
		}
	});
	pi.on("agent_settled", (_event, ctx) => {
		if (run?.session === ctx.sessionManager) run = undefined;
	});

	let finish = transcript.bind(pi);
	pi.on("message_start", ({ message }, ctx) => {
		if (ctx.mode !== "tui" || message.role !== "assistant") return;
		finish = transcript.bind(pi);
	});
	pi.on("message_end", ({ message }) => {
		if (message.role === "assistant") finish(message);
	});

	// The normal proposal and the fallback must use the same tool evidence.
	function delivery(message: SessionMessageEntry["message"], ctx: ExtensionContext) {
		const files = readFiles(declarations(message));
		badges(ctx)?.annotate(files);
		return files;
	}

	pi.on("turn_end", (event, ctx) => {
		pendingReply = undefined;
		const message = event.message;
		if (ctx.mode !== "tui" || event.outcome !== "completed" || event.toolResults.length) return;
		const files = delivery(message, ctx);
		if (!files.length) return;
		pendingReply = event.messageEntryId;
		if (event.entries.some(entry => entry.type === "custom" && entry.customType === entryType)) return;
		return { entries: [...event.entries, { type: "custom", customType: entryType, data: files }] };
	});

	// A later turn_end hook can replace the entire draft. Check only the reply we just proposed.
	pi.on("turn_start", (_event, ctx) => checkDelivery(ctx));
	pi.on("agent_end", (_event, ctx) => checkDelivery(ctx));
	function checkDelivery(ctx: ExtensionContext) {
		const id = pendingReply;
		pendingReply = undefined;
		if (!id || ctx.mode !== "tui") return;
		const last = ctx.sessionManager.getBranch().findLast(entry =>
			entry.type === "message" || (entry.type === "custom" && entry.customType === entryType));
		// A queued follow-up may deliver the same file again. Start fresh for
		// committed paths only, retaining evidence for other pending deliveries.
		if (last?.type === "custom") {
			badges(ctx)?.forget(readFiles(last.data));
			return;
		}
		if (last?.type !== "message" || last.id !== id) return;
		const files = delivery(last.message, ctx);
		if (!files.length) return;
		pi.appendEntry(entryType, files);
		badges(ctx)?.forget(files);
	}

	// Pi rebuilds components on tool expansion. Fold each entry independently.
	function foldFor(entry: object) {
		if (tui?.mode !== "fullscreen") return;
		const fold = folds.get(entry) ?? { expanded: false };
		folds.set(entry, fold);
		return fold;
	}

	pi.registerEntryRenderer(entryType, (entry, _options, theme) => {
		const files = transcript.savedCard(entry.id) ?? readFiles(entry.data);
		if (files.length) return card(files, theme, foldFor(entry), clicks);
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
