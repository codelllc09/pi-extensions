// Activate the renderer only during Pi's own assistant Markdown transform.
import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getCapabilities, type OverlayHandle, type TUI } from "@earendil-works/pi-tui";
import { install } from "./renderer.ts";
import { viewer } from "./viewer.ts";

const PROMPT = "Assistant replies render GitHub alerts and Obsidian callouts: > [!NOTE], > [!TIP], " +
	"> [!IMPORTANT], > [!WARNING], > [!CAUTION], plus Obsidian types such as > [!info], > [!todo], " +
	"> [!success], > [!question], > [!danger], > [!bug], > [!example], > [!quote] (optional custom title " +
	"after the type). Also ==highlight== and footnotes ([^1] with [^1]: definitions). Use callout blocks " +
	"proactively for key takeaways, warnings, and caveats so the user can find important points faster; use " +
	"==highlight== and footnotes when they make the reply clearer.";

export default function mdRenderer(pi: ExtensionAPI) {
	let view: ReturnType<typeof install> | undefined;
	let overlay: OverlayHandle | undefined;
	function close() {
		overlay?.hide();
		overlay = undefined;
	}
	function dispose() {
		close();
		view?.dispose();
		view = undefined;
	}

	pi.registerMarkdownTransformer((source, context) => {
		if (context.messageType !== "assistant" || !view) return source;
		view.activate(source, context.isStreaming);
		return view.extend(source);
	}, { messageTypes: ["assistant"] });

	pi.on("session_start", (_, ctx) => {
		dispose();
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
			preview(upload, title) {
				if (view !== active || screen?.mode !== "fullscreen" || screen.hasOverlay() ||
					getCapabilities().images !== "kitty" || pi.getSettings().terminal?.showImages === false) return;
				const panel = viewer(screen, upload, title, () => {
					if (overlay === handle) close();
				});
				if (!panel) return;
				const handle = screen.showOverlay(panel, { width: "100%" });
				overlay = handle;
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
	pi.on("before_agent_start", (event, ctx) => {
		if (ctx.mode !== "tui" || !view) return;
		const guidelines = event.systemPromptOptions.promptGuidelines;
		if (!guidelines.includes(PROMPT)) guidelines.push(PROMPT);
	});
	pi.on("session_shutdown", dispose);
}
