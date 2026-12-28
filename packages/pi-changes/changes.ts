// Collect only successful Pi mutations. Keep all transient state local to this instance.
import { isAbsolute, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { changeCard } from "./card.ts";
import { Changes, pathKey } from "./stats.ts";

const entryType = "pi-changes";

export default function changes(pi: ExtensionAPI) {
	// Entry renderers lack the TUI mode. Capture Pi's live reference without leaving a widget.
	let tui: TUI | undefined;
	let session: ExtensionContext["sessionManager"] | undefined;
	let unsubscribe: (() => void) | undefined;
	let run: {
		changes: Changes;
		start: string | null;
		checked: string | null;
		paths: Map<string, unknown>;
	} | undefined;
	const folds = new WeakMap<object, { expanded: boolean }>();
	pi.on("session_start", (_event, ctx) => {
		unsubscribe?.();
		run = undefined;
		session = undefined;
		if (ctx.mode !== "tui") return;
		session = ctx.sessionManager;
		// Only the requesting session can ask about its own live run, even on a shared bus.
		unsubscribe = pi.events.on("pi-changes:status", request => {
			if (!session || !run || !request || typeof request !== "object" || !("session" in request) ||
				request.session !== session || !("statuses" in request) || !(request.statuses instanceof Map)) return;
			for (const path of request.statuses.keys()) {
				if (typeof path !== "string") continue;
				const status = run.changes.status(path);
				if (status) request.statuses.set(path, status);
			}
		});
		const key = entryType + "-tui-mode";
		ctx.ui.setWidget(key, ui => {
			tui = ui;
			return { render: () => [], invalidate() {} };
		});
		ctx.ui.setWidget(key, undefined);
	});

	pi.on("before_agent_start", (_event, ctx) => {
		run = undefined;
		if (ctx.mode !== "tui") return;
		const start = ctx.sessionManager.getLeafId();
		run = { changes: new Changes(ctx.cwd), start, checked: start, paths: new Map() };
	});
	// A queued follow-up can deliver the same path again in this run. Reset only
	// files in committed cards, after turn_start has had a chance to restore a lost draft.
	pi.on("message_start", ({ message }, ctx) => {
		if (!run || message.role !== "assistant") return;
		const delivered = deliveries(ctx.sessionManager, run.checked);
		run.checked = ctx.sessionManager.getLeafId();
		if (delivered) run.changes.forget(delivered);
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
		run.changes.finish(id, path, event.toolName === "edit" ? event.result?.details : undefined, event.toolName);
	});
	// A later before-settle handler can still continue the run. Publish once all work has ended.
	pi.on("agent_settled", (event, ctx) => {
		const finished = run;
		run = undefined;
		if (!finished || event.aborted) return;
		const delivered = deliveries(ctx.sessionManager, finished.start);
		if (!delivered) return;
		const data = finished.changes.summary(delivered);
		if (data.length) pi.appendEntry(entryType, data);
	});
	pi.on("session_shutdown", () => {
		unsubscribe?.();
		unsubscribe = undefined;
		run = undefined;
		session = undefined;
	});
	pi.registerEntryRenderer(entryType, (entry, _options, theme) => {
		// Pi rebuilds the component on tool expansion. Keep this card's state on its own.
		const fold = folds.get(entry) ?? { expanded: false };
		folds.set(entry, fold);
		const rows = session ? replayRows(pi, session, entry.parentId, entry.data) : entry.data;
		return changeCard(rows, theme, tui?.mode === "fullscreen" ? fold : undefined, event => {
			// A fold may put a file link in another card under the next press.
			pi.events.emit("pi-changes:toggle", { sessionId: session?.getSessionId(), x: event.screenX, y: event.screenY });
		});
	});
}

// Ask only about the adjacent card. Never drop a row based on a previous reply or a plain path.
function replayRows(pi: ExtensionAPI, session: ExtensionContext["sessionManager"], id: string | null, data: unknown) {
	if (!Array.isArray(data)) return data;
	const seen = new Set<string>();
	while (id && !seen.has(id)) {
		seen.add(id);
		const entry = session.getEntry(id);
		if (!entry || entry.type === "message" || entry.type === "branch_summary") break;
		id = entry.parentId;
		if (entry.type !== "custom") continue;
		if (entry.customType === entryType) break;
		if (entry.customType !== "pi-artifacts") continue;
		// Pi dispatches event handlers synchronously. With no listener the original rows stand.
		const paths = new Set<string>();
		pi.events.emit("pi-artifacts:card-paths", { sessionId: session.getSessionId(), cardId: entry.id, paths });
		if (!paths.size) break;
		const delivered = new Set(Array.from(paths, pathKey));
		const cwd = session.getCwd();
		const header = session.getHeader();
		// Forks rewrite the header cwd without rebasing the saved relative paths.
		if (header?.parentSession || !header?.cwd || pathKey(resolve(header.cwd)) !== pathKey(resolve(cwd))) break;
		return data.filter(row => typeof row?.path === "string" && !delivered.has(pathKey(resolve(cwd, row.path))));
	}
	return data;
}

// Stop at this run's original leaf. A second installation can have committed the summary already.
function deliveries(session: ExtensionContext["sessionManager"], start: string | null): string[] | undefined {
	const paths: string[] = [];
	const seen = new Set<string>();
	let id = session.getLeafId();
	while (id !== start) {
		if (!id || seen.has(id)) return [];
		seen.add(id);
		const entry = session.getEntry(id);
		if (!entry) return [];
		id = entry.parentId;
		if (entry.type === "custom" && entry.customType === entryType) return;
		if (entry.type !== "custom" || entry.customType !== "pi-artifacts" || !Array.isArray(entry.data)) continue;
		for (const item of entry.data) {
			if (typeof item?.path === "string" && isAbsolute(item.path) && typeof item.label === "string") {
				paths.push(item.path);
			}
		}
	}
	return paths;
}
