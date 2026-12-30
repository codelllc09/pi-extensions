// Mount one rail beside Pi's native scroll view, keeping its document and input dock intact.
import type { ExtensionAPI, SessionEntry, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Container, HStack, isViewportTUI, ScrollView, type TUI, VStack } from "@earendil-works/pi-tui";
import { preserveImages } from "./image-rows.ts";
import { palette } from "./preview.ts";
import { Rail, type Side } from "./rail.ts";
import { liveClock, renderedLines, transcript } from "./transcript.ts";

export default function turnNavigator(pi: ExtensionAPI) {
	let detach: (() => void) | undefined;

	function dispose() {
		detach?.();
		detach = undefined;
	}

	pi.on("session_shutdown", dispose);
	pi.on("session_start", (_, ctx) => {
		dispose();
		if (ctx.mode !== "tui") return;
		const side = process.env.PI_TURN_NAVIGATOR_SIDE?.trim().toLowerCase() === "right" ? "right" : "left";
		// Pi invalidates widgets when /settings replaces the renderer, without a session_start.
		// The zero-row widget observes that change even in regular mode.
		ctx.ui.setWidget("pi-turn-navigator", (ref, theme) => {
			let renderer: TUI | undefined;
			let remove: (() => void) | undefined;
			function sync() {
				const next = ref.valueOf() as TUI;
				if (detach !== release || next === renderer) return;
				remove?.();
				renderer = next;
				remove = attach(next, theme, side, () => ctx.sessionManager.getBranch());
			}
			function release() {
				remove?.();
				remove = undefined;
				if (detach === release) detach = undefined;
			}
			detach = release;
			sync();
			return { render: () => [], invalidate: sync, dispose: release };
		}, { placement: "belowEditor" });
	});
}

export function attach(tui: TUI, theme: Theme, side: Side, getBranch: () => SessionEntry[] = () => []) {
	if (tui.mode !== "fullscreen" || !isViewportTUI(tui)) return;
	// Pi has a public setLayoutRoot but no public getter. Decline unfamiliar layouts.
	const roots = () => (tui as TUI & { getMountedRoots?(): readonly Component[] }).getMountedRoots?.();
	const mounted = roots();
	const root = mounted?.[0];
	if (mounted?.length !== 1 || !(root instanceof VStack) || root.children.length !== 2) return;
	const [view, dock] = root.children;
	if (!(view instanceof ScrollView) || !view.primary || !(dock instanceof VStack)) return;
	const document = view.children[0];
	if (!(document instanceof Container)) return;

	const turns = transcript(document);
	const colors = () => palette(theme.appearance === "light", theme.getColorMode());
	const rail = new Rail(tui, view, side, colors, liveClock(getBranch));
	let closed = false;
	let pending = false;

	// This predicate also runs on viewport-only frames for which Pi reuses cached lines.
	// Read the measurements after both columns settle, including when the rail is on the left.
	function visible({ width }: { width: number }) {
		if (!closed && !pending) {
			pending = true;
			queueMicrotask(() => {
				pending = false;
				if (!closed && roots()?.[0] === shell) rail.update(turns());
			});
		}
		return !closed && rail.visibleAt(width);
	}

	const { columns } = rail;
	const bar = { component: rail, basis: columns, grow: 0, shrink: 0, minSize: columns, visible };
	const body = flex(new TranscriptColumn([flex(view)]));
	const row = new HStack(side === "right" ? [body, bar] : [bar, body]);
	const shell = new VStack([flex(row), { component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 }]);
	shell.handleMouse = event => {
		if (event.type === "move" || event.type === "press" || event.type === "wheel") rail.dismiss();
		return undefined;
	};
	const unlisten = tui.addInputListener(data => {
		if (!data.startsWith("\x1b[<")) rail.dismiss();
		return undefined;
	});
	tui.setLayoutRoot(shell);
	const restore = preserveImages(tui, view, rail, () => renderedLines(document), () => !closed && roots()?.[0] === shell);

	return () => {
		if (closed) return;
		closed = true;
		unlisten();
		restore?.();
		rail.dismiss();
		if (roots()?.[0] === shell) tui.setLayoutRoot(root);
	};
}

function flex(component: Component) {
	return { component, basis: 0, grow: 1, shrink: 1, minSize: 1 };
}

// HStack measures each column before laying it out. This stretched column needs
// no intrinsic height, so don't render the entire transcript a second time.
class TranscriptColumn extends VStack {
	override render() { return []; }
}
