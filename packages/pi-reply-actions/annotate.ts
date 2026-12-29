// Use Plannotator's public event API. The browser returns to this draft, never to the model.
import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ReviewState } from "./bar.ts";
import { marker } from "./references.ts";

type Response = { status: "handled"; result: { exit?: boolean; nothingToSend?: boolean; feedback?: string } }
	| { status: "error" | "unavailable"; error?: string };

export function reviews(pi: ExtensionAPI, ctx: ExtensionContext, available: boolean, refresh: () => void) {
	let active: { id: string; barId: string; opening?: NodeJS.Timeout } | undefined;
	const off = pi.events.on("plannotator:session-opened", event => {
		if (!active || (event as { requestId?: string } | null)?.requestId !== active.id) return;
		clearTimeout(active.opening);
		active.opening = undefined;
		refresh();
	});

	function clear() {
		clearTimeout(active?.opening);
		active = undefined;
	}

	function start(barId: string, reply: { id: string; text: string }) {
		if (!available) return ctx.ui.notify("Annotate needs Plannotator. Start Pi with -e npm:@plannotator/pi-extension.", "warning");
		if (active) return ctx.ui.notify("Finish the open Plannotator review first.", "info");
		const requestId = randomUUID();
		const opening = setTimeout(() => {
			if (active?.id !== requestId) return;
			clear();
			refresh();
			ctx.ui.notify("Plannotator did not open. Try again.", "warning");
		}, 30_000).unref();
		active = { id: requestId, barId, opening };
		refresh();

		pi.events.emit("plannotator:request", {
			requestId, action: "annotate-last", payload: { markdown: reply.text },
			respond(response: Response) {
				if (active?.id !== requestId) return;
				clear();
				refresh();
				if (response.status !== "handled") {
					ctx.ui.notify(response.error || "Plannotator is unavailable.", "error");
					return;
				}
				const { feedback, exit, nothingToSend } = response.result;
				if (exit || nothingToSend || !feedback?.trim()) return;
				if (!ctx.sessionManager.getBranch().some(entry => entry.id === barId)) {
					ctx.ui.notify("The reviewed reply is no longer in this branch. Feedback was not pasted.", "warning");
					return;
				}
				ctx.ui.pasteToEditor(feedbackDraft(ctx.ui.getEditorText(), reply.id, feedback));
				ctx.ui.notify("Feedback added to your draft.", "info");
			},
		});
	}

	return {
		start,
		state(barId: string): ReviewState {
			if (!available) return "absent";
			if (active?.barId !== barId) return "ready";
			return active.opening ? "opening" : "reviewing";
		},
		get busy() { return !!active; },
		dispose() { off(); clear(); },
	};
}

// Keep a single comment visible instead of triggering Pi's large-paste fold.
// Preserve the full payload when there are other notes, attachments or unknown formats.
export function feedbackDraft(draft: string, id: string, feedback: string) {
	const ref = marker(id);
	const prefix = (draft ? "\n\n" : "") + (draft.includes(ref) ? "" : ref + "\n");
	const raw = stripVTControlCharacters(feedback.trim()).replace(/\r\n?/g, "\n");
	const single = /^# Message Feedback\n\nI've reviewed this message and have 1 piece of feedback:\n\n## 1\. \(line (\d+)\) Feedback on: "(.+)"\n> (.+)\n\n---$/;
	const text = raw.replace(single, "> L$1 · $2\n\n$3");
	return prefix + text + "\n";
}
