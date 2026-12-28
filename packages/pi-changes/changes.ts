// Collect only successful Pi mutations. Keep all transient state local to this instance.
import { isAbsolute } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { changeCard } from "./card.ts";
import { Changes } from "./stats.ts";

const entryType = "pi-changes";

export default function changes(pi: ExtensionAPI) {
	// Entry renderers lack the TUI mode. Capture Pi's live reference without leaving a widget.
	let tui: TUI | undefined;
	const folds = new WeakMap<object, { expanded: boolean }>();
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		const key = entryType + "-tui-mode";
		ctx.ui.setWidget(key, ui => {
			tui = ui;
			return { render: () => [], invalidate() {} };
		});
		ctx.ui.setWidget(key, undefined);
	});

	let run: { changes: Changes; start: string | null; paths: Map<string, unknown> } | undefined;
	pi.on("before_agent_start", (_event, ctx) => {
		run = ctx.mode === "tui" ? {
			changes: new Changes(ctx.cwd),
			start: ctx.sessionManager.getLeafId(),
			paths: new Map(),
		} : undefined;
	});
	pi.on("tool_call", event => {
		if (event.toolName === "edit" || event.toolName === "write") {
			run?.changes.begin(event.toolCallId, event.input.path);
		}
	});
	pi.on("tool_result", event => {
		// Later handlers may still reject this result. The end event carries the final status.
		if (event.toolName === "edit" || event.toolName === "write") {
			run?.paths.set(event.toolCallId, event.input.path);
		}
	});
	pi.on("tool_execution_end", event => {
		if (!run || (event.toolName !== "edit" && event.toolName !== "write")) return;
		const id = event.toolCallId;
		const path = run.paths.get(id);
		run.paths.delete(id);
		if (event.isError || path === undefined) return run.changes.discard(id);
		run.changes.finish(id, path, event.toolName === "edit" ? event.result?.details : undefined);
	});
	// A later before-settle handler can still continue the run. Publish once all work has ended.
	pi.on("agent_settled", (event, ctx) => {
		const finished = run;
		run = undefined;
		if (!finished || event.aborted) return;
		const data = finished.changes.summary(deliveries(ctx.sessionManager, finished.start));
		if (data.length) pi.appendEntry(entryType, data);
	});
	pi.on("session_shutdown", () => { run = undefined; });
	pi.registerEntryRenderer(entryType, (entry, _options, theme) => {
		// Pi rebuilds the component on tool expansion. Keep this card's state on its own.
		const fold = folds.get(entry) ?? { expanded: false };
		folds.set(entry, fold);
		return changeCard(entry.data, theme, tui?.mode === "fullscreen" ? fold : undefined);
	});
}

// Read delivery cards committed by turn_end, stopping at this run’s original leaf.
function deliveries(session: ExtensionContext["sessionManager"], start: string | null): string[] {
	const paths: string[] = [];
	const seen = new Set<string>();
	let id = session.getLeafId();
	while (id !== start) {
		if (!id || seen.has(id)) return [];
		seen.add(id);
		const entry = session.getEntry(id);
		if (!entry) return [];
		id = entry.parentId;
		if (entry.type !== "custom" || entry.customType !== "pi-artifacts" || !Array.isArray(entry.data)) continue;
		for (const item of entry.data) {
			if (typeof item?.path === "string" && isAbsolute(item.path) && typeof item.label === "string") {
				paths.push(item.path);
			}
		}
	}
	return paths;
}
