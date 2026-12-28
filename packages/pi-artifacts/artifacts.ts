// Pi owns the transcript and routes file links. Only declared outputs get a card.
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { card, fileSize, shorten, type Clicks } from "./card.ts";
import { readFiles, type Artifact } from "./declarations.ts";
import { branchFiles, declarations, entryType, Transcript } from "./history.ts";

const instructions = [
	"For files the user should open or use, put all declarations together at the end of the final reply, one per line:",
	':artifact[Short description]{path="ABSOLUTE_PATH"}',
	"Use verified absolute local paths, forward slashes on Windows and labels in the user's language.",
	"Describe purpose only. Leave out status words like new or modified.",
	"Omit [Short description] if it only repeats or translates the filename or format.",
	"Keep these lines outside lists and code blocks. Do not repeat the paths in prose.",
	"Skip source references, routine code edits, temporary and intermediate files.",
	"Omit the declarations when there are no deliverables.",
].join("\n");

export default function artifacts(pi: ExtensionAPI) {
	// Entry renderers lack the TUI mode. Capture Pi's live reference without leaving a widget.
	let tui: TUI | undefined;
	const transcript = new Transcript();
	let clicks: Clicks = {};
	let unsubscribe: (() => void) | undefined;
	let pendingReply: string | undefined;
	const folds = new WeakMap<object, { expanded: boolean }>();
	pi.on("session_start", (_event, ctx) => {
		unsubscribe?.();
		pendingReply = undefined;
		if (ctx.mode !== "tui") return;
		const session = ctx.sessionManager;
		transcript.reset(session);
		clicks = {};
		// A historical Changes entry can still list files missed by an older delivery card.
		const offPaths = pi.events.on("pi-artifacts:card-paths", request => {
			if (!request || typeof request !== "object" || !("sessionId" in request) ||
				request.sessionId !== session.getSessionId() || !("cardId" in request) ||
				typeof request.cardId !== "string" || !("paths" in request) || !(request.paths instanceof Set)) return;
			const entry = session.getEntry(request.cardId);
			if (entry?.type !== "custom" || entry.customType !== entryType) return;
			for (const path of transcript.savedCard(request.cardId)?.recovered ?? []) request.paths.add(path);
		});
		const offToggle = pi.events.on("pi-changes:toggle", event => {
			if (!event || typeof event !== "object" || !("sessionId" in event) ||
				event.sessionId !== session.getSessionId() || !("x" in event) || !("y" in event) ||
				typeof event.x !== "number" || typeof event.y !== "number") return;
			clicks.last = { x: event.x, y: event.y, time: Date.now() };
		});
		unsubscribe = () => { offPaths(); offToggle(); };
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

	pi.on("session_shutdown", () => {
		unsubscribe?.();
		unsubscribe = undefined;
		pendingReply = undefined;
		transcript.reset();
	});
	let finish = transcript.bind(pi);
	pi.on("message_start", ({ message }, ctx) => {
		if (ctx.mode === "tui" && message.role === "assistant") finish = transcript.bind(pi);
	});
	pi.on("message_end", ({ message }) => {
		if (message.role === "assistant") finish(message);
	});

	// Ask the optional observer once per card. Never infer an action from the model's label.
	function addStatuses(files: Artifact[], ctx: ExtensionContext) {
		const statuses = new Map<string, unknown>(files.map(file => [file.path, undefined]));
		pi.events.emit("pi-changes:status", { session: ctx.sessionManager, statuses });
		for (const file of files) {
			const status = statuses.get(file.path);
			if (status === "new" || status === "modified") file.status = status;
		}
	}

	pi.on("turn_end", (event, ctx) => {
		pendingReply = undefined;
		const message = event.message;
		if (ctx.mode !== "tui" || event.outcome !== "completed" || event.toolResults.length) return;
		const files = readFiles(declarations(message));
		if (!files.length || event.entries.some(entry => entry.type === "custom" && entry.customType === entryType)) return;
		addStatuses(files, ctx);
		pendingReply = event.messageEntryId;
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
		if (last?.type !== "message" || last.id !== id) return;
		const files = readFiles(declarations(last.message));
		if (!files.length) return;
		addStatuses(files, ctx);
		pi.appendEntry(entryType, files);
	}

	pi.registerEntryRenderer(entryType, (entry, _options, theme) => {
		// Pi rebuilds the component on tool expansion. Keep this card's state on its own.
		const fold = folds.get(entry) ?? { expanded: false };
		folds.set(entry, fold);
		const files = transcript.savedCard(entry.id)?.files ?? readFiles(entry.data);
		if (!files.length) return;
		return card(files, theme, tui?.mode === "fullscreen" ? fold : undefined, clicks);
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
