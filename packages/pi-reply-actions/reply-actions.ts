// Attach one lightweight, non-model entry to each completed answer in fullscreen Pi.
import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type TUI } from "@earendil-works/pi-tui";
import { reviews } from "./annotate.ts";
import { bar, type Action } from "./bar.ts";
import { assistantText, entryType, forkPoint, replyFor } from "./reply.ts";
import { marker, references } from "./references.ts";

export default function replyActions(pi: ExtensionAPI) {
	references(pi);
	let current: { ctx: ExtensionContext; review: ReturnType<typeof reviews>; forking: boolean } | undefined;

	function reset() {
		current?.review.dispose();
		current = undefined;
	}

	pi.on("session_shutdown", reset);
	pi.on("session_start", (_event, ctx) => {
		reset();
		if (ctx.mode !== "tui") return;
		// Entry renderers don't receive the TUI. A temporary, empty widget supplies it.
		let screen: TUI | undefined;
		ctx.ui.setWidget(entryType, tui => {
			screen = tui;
			return { render: () => [], invalidate() {} };
		});
		ctx.ui.setWidget(entryType, undefined);
		if (screen?.mode !== "fullscreen") return;
		const review = reviews(pi, ctx, hasCommand("plannotator-last"), () => screen?.requestRender());
		current = { ctx, review, forking: false };
		screen.requestRender();
	});

	pi.on("turn_end", (event, ctx) => {
		if (!current || ctx.mode !== "tui" || event.outcome !== "completed" || event.toolResults.length) return;
		if (event.message.role !== "assistant" || event.message.stopReason !== "stop" || !assistantText(event.message)) return;
		if (event.entries.some(entry => entry.type === "custom" && entry.customType === entryType)) return;
		return { entries: [...event.entries, { type: "custom", customType: entryType }] };
	});

	pi.registerEntryRenderer(entryType, (entry, _options, theme) => {
		// Pi can build a fork's transcript before it emits session_start. Bind on first render.
		let owner = current;
		return bar(theme, () => (owner ??= current)?.review.state(entry.id), action => {
			const session = owner;
			if (!session || session !== current || session.forking) return;
			void run(action, entry.id, session).catch(error => {
				if (session === current) session.ctx.ui.notify(String(error), "error");
			});
		});
	});

	// Only a command context can fork. Pi retains the clicked bar and everything preceding it.
	pi.registerCommand("fork-reply", {
		description: "Start a new session after the latest reply with an action bar",
		handler: async (args, ctx) => {
			const session = current;
			if (!session || session.forking) return;
			const branch = ctx.sessionManager.getBranch();
			const id = args.trim() || branch.findLast(e => e.type === "custom" && e.customType === entryType)?.id;
			const reply = id && replyFor(branch, id);
			if (!reply || !id) return ctx.ui.notify("No matching reply in this branch.", "warning");
			function ready() {
				if (!ctx.isIdle() || ctx.hasPendingMessages() || session?.review.busy) {
					ctx.ui.notify("Finish the current task or review before forking.", "warning");
					return false;
				}
				if (ctx.ui.getEditorText()) {
					ctx.ui.notify("Your draft is still here. Send or clear it before forking.", "warning");
					return false;
				}
				return true;
			}
			if (!ready()) return;
			session.forking = true;
			try {
				if (!await ctx.ui.confirm("Fork after this reply?", preview(reply.text))) return;
				if (session !== current || !ready()) return;
				const end = forkPoint(ctx.sessionManager.getBranch(), id);
				if (end) await ctx.fork(end, { position: "at" });
			} finally {
				session.forking = false;
			}
		},
	});

	// Never submit a missing command as a prompt, or pass reply text as command arguments.
	function hasCommand(name: string, file?: string) {
		return pi.getCommands().some(c => c.source === "extension" && c.name === name &&
			(!file || basename(c.sourceInfo.path) === file));
	}
	function dispatch(name: string, file: string, arg: string | number) {
		if (!hasCommand(name, file)) return false;
		pi.sendUserMessage("/" + name + " " + arg, { expandPromptTemplates: true });
		return true;
	}

	async function run(action: Action, id: string, session: NonNullable<typeof current>) {
		const { ctx, review } = session;
		const reply = replyFor(ctx.sessionManager.getBranch(), id);
		if (!reply) return ctx.ui.notify("Reply no longer in this branch.", "warning");
		switch (action) {
			case "Copy":
				if (reply.copyNumber && dispatch("copy-reply", "copy-reply.ts", reply.copyNumber)) return;
				await copyToClipboard(reply.text);
				if (session === current) ctx.ui.notify("Copied reply.", "info");
				return;
			case "Reply": {
				const ref = marker(reply.id);
				const present = ctx.ui.getEditorText().includes(ref);
				if (!present) ctx.ui.pasteToEditor(ref + " ");
				const prefix = present ? "Already in draft · " : "↩ ";
				ctx.ui.notify(prefix + reply.id + " · " + preview(reply.text), "info");
				return;
			}
			case "Annotate":
				return review.start(id, reply);
			case "Fork":
				if (!dispatch("fork-reply", "reply-actions.ts", id)) ctx.ui.notify("Fork command unavailable.", "warning");
		}
	}
}

function preview(text: string) {
	const first = stripVTControlCharacters(text.split("\n", 1)[0]);
	return truncateToWidth(first.replace(/^#+\s+/, "").replaceAll("**", ""), 62);
}
