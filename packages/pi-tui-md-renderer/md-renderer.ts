// Activate the renderer only during Pi's own assistant Markdown transform.
import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { install } from "./renderer.ts";

export default function mdRenderer(pi: ExtensionAPI) {
	let view: ReturnType<typeof install> | undefined;

	pi.registerMarkdownTransformer((source, context) => {
		if (context.messageType === "assistant") view?.activate(source, context.isStreaming);
		return source;
	}, { messageTypes: ["assistant"] });

	pi.on("session_start", (_, ctx) => {
		view?.dispose();
		view = undefined;
		if (ctx.mode !== "tui") return;
		let screen: (TUI & { flash?(message: string): void }) | undefined;
		ctx.ui.setWidget("pi-tui-md-renderer", tui => {
			screen = tui;
			return { render: () => [], invalidate() {} };
		});
		ctx.ui.setWidget("pi-tui-md-renderer", undefined);
		const active = install({
			root: ctx.cwd,
			light: () => ctx.ui.theme.appearance === "light",
			fullscreen: () => screen?.mode === "fullscreen",
			images: () => {
				const terminal = pi.getSettings().terminal;
				return terminal?.showImages === false ? 0 : terminal?.imageWidthCells ?? 60;
			},
			async copy(text) {
				try {
					await copyToClipboard(text);
				} catch {
					if (view === active) ctx.ui.notify("Could not copy code", "error");
					return;
				}
				// A regular notification adds transcript rows and shifts the next button.
				if (view === active && screen?.mode === "fullscreen") screen.flash?.("Code copied");
			},
		});
		view = active;
		screen?.requestRender();
	});
	pi.on("session_shutdown", () => {
		view?.dispose();
		view = undefined;
	});
}
