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

	let run: { changes: Changes; start: string | null } | undefined;
	pi.on("before_agent_start", (_event, ctx) => {
		run = ctx.mode === "tui" ? { changes: new Changes(ctx.cwd), start: ctx.sessionManager.getLeafId() } : undefined;
	});
	pi.on("tool_call", event => {
		if (event.toolName === "edit" || event.toolName === "write") {
			run?.changes.begin(event.toolCallId, event.input.path);
		}
	});
	pi.on("tool_result", event => {
		if (event.isError) return;
		if (event.toolName === "edit" || event.toolName === "write") {
			run?.changes.finish(event.toolCallId, event.input.path, event.toolName === "edit" ? event.details : undefined);
		}
	});
	pi.on("tool_execution_end", event => {
		// A blocked call never emits tool_result.
		run?.changes.discard(event.toolCallId);
	});
	pi.on("agent_before_settle", (event, ctx) => {
		if (!run || event.continue || event.context.pendingMessages.length) return;
		const data = run.changes.summary(deliveries(ctx.sessionManager, run.start));
		if (data.length) {
			return { entries: [...event.entries, { type: "custom", customType: entryType, data }] };
		}
	});
	const clear = () => { run = undefined; };
	pi.on("agent_settled", clear);
	pi.on("session_shutdown", clear);
	pi.registerEntryRenderer(entryType, (entry, _options, theme) => {
		// Pi rebuilds the component on tool expansion. Keep this card's state on its own.
		const fold = folds.get(entry) ?? { expanded: false };
		folds.set(entry, fold);
		return changeCard(entry.data, theme, tui?.mode === "fullscreen" ? fold : undefined);
	});
}

// turn_end commits delivery cards before agent_before_settle. Stop at this run's original leaf.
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
