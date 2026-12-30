// Attach to this session's transcript only. Pi still owns all messages and tools.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, type KeyId } from "@earendil-works/pi-tui";
import { attachTranscript } from "./transcript.ts";

export default function cleanView(pi: ExtensionAPI) {
	const key = process.env.PI_CLEAN_VIEW_KEY?.trim().toLowerCase() ?? "f2";
	let view: ReturnType<typeof attachTranscript> | undefined;
	function dispose() {
		view?.dispose();
		view = undefined;
	}

	pi.on("session_start", (_, ctx) => {
		dispose();
		if (ctx.mode !== "tui") return;

		// The widget factory exposes the mounted TUI. Leave no widget or spacer behind.
		ctx.ui.setWidget("clean-view", (tui, theme) => {
			const document = tui.children[0];
			const chat = document instanceof Container ? document.children.at(-1) : undefined;
			if (chat instanceof Container) view = attachTranscript(chat, tui, theme);
			return { render: () => [], invalidate() {} };
		});
		ctx.ui.setWidget("clean-view", undefined);
		if (!view) ctx.ui.notify("Clean view unavailable in this Pi layout.", "warning");
	});
	pi.on("session_shutdown", dispose);
	pi.on("agent_start", () => view?.start());
	// Retries and queued prompts can continue past agent_end.
	pi.on("agent_settled", () => view?.settle());

	if (key) pi.registerShortcut(key as KeyId, {
		description: "Expand or fold all completed work",
		handler: () => { view?.toggle(); },
	});
}
