// Collect only successful Pi mutations. Keep all transient state local to this instance.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { changeCard } from "./card.ts";
import { Changes } from "./stats.ts";

const entryType = "pi-changes";

export default function changes(pi: ExtensionAPI) {
	let run: Changes | undefined;
	pi.on("before_agent_start", (_event, ctx) => {
		run = ctx.mode === "tui" ? new Changes(ctx.cwd) : undefined;
	});
	pi.on("tool_call", event => {
		if (event.toolName === "edit" || event.toolName === "write") {
			run?.begin(event.toolCallId, event.input.path);
		}
	});
	pi.on("tool_result", event => {
		if (event.isError) return;
		if (event.toolName === "edit" || event.toolName === "write") {
			run?.finish(event.toolCallId, event.input.path, event.toolName === "edit" ? event.details : undefined);
		}
	});
	pi.on("tool_execution_end", event => {
		// A blocked call never emits tool_result.
		run?.discard(event.toolCallId);
	});
	pi.on("agent_before_settle", event => {
		if (!run || event.continue || event.context.pendingMessages.length) return;
		const data = run.summary();
		if (data.length) {
			return { entries: [...event.entries, { type: "custom", customType: entryType, data }] };
		}
	});
	const clear = () => { run = undefined; };
	pi.on("agent_settled", clear);
	pi.on("session_shutdown", clear);
	pi.registerEntryRenderer(entryType, (entry, options, theme) => changeCard(entry.data, options, theme));
}
