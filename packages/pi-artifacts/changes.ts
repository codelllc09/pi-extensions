// Track one interactive run. Only a tool's final successful result can establish a status.
import { isAbsolute } from "node:path";
import type {
	ExtensionContext, ToolCallEvent, ToolExecutionEndEvent, ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import type { Artifact } from "./declarations.ts";
import { changeEntryType, entryType } from "./history.ts";
import { Changes } from "./stats.ts";

type Session = ExtensionContext["sessionManager"];

export class ChangeRun {
	readonly session: Session;
	private readonly changes: Changes;
	private readonly start: string | null;
	private checked: string | null;
	private readonly paths = new Map<string, unknown>();

	constructor(ctx: ExtensionContext) {
		this.session = ctx.sessionManager;
		this.changes = new Changes(ctx.cwd);
		this.start = this.session.getLeafId();
		this.checked = this.start;
	}

	begin(event: ToolCallEvent) {
		if (event.toolName === "edit" || event.toolName === "write") {
			this.changes.begin(event.toolCallId, event.input.path);
		}
	}

	result(event: ToolResultEvent) {
		// Later handlers may still reject this result. Wait for tool_execution_end.
		if (event.toolName === "edit" || event.toolName === "write") {
			this.paths.set(event.toolCallId, event.input.path);
		}
	}

	end(event: ToolExecutionEndEvent) {
		if (event.toolName !== "edit" && event.toolName !== "write") return;
		const id = event.toolCallId;
		const path = this.paths.get(id);
		this.paths.delete(id);
		if (event.isError || path === undefined) return this.changes.discard(id);
		this.changes.finish(id, path, event.toolName === "edit" ? event.result?.details : undefined, event.toolName);
	}

	annotate(files: Artifact[]) {
		for (const file of files) {
			const status = this.changes.status(file.path);
			if (status) file.status = status;
		}
	}

	// A queued follow-up can deliver the same path again in this run. Forget only
	// committed cards, after turn_start has had a chance to restore a lost draft.
	nextReply() {
		const delivered = deliveries(this.session, this.checked);
		this.checked = this.session.getLeafId();
		if (delivered) this.changes.forget(delivered);
	}

	summary() {
		const delivered = deliveries(this.session, this.start);
		if (delivered) return this.changes.summary(delivered);
	}
}

// Stop at this run's original leaf. A second installation can have committed the summary already.
function deliveries(session: Session, start: string | null): string[] | undefined {
	const paths: string[] = [];
	const seen = new Set<string>();
	let id = session.getLeafId();
	while (id !== start) {
		if (!id || seen.has(id)) return [];
		seen.add(id);
		const entry = session.getEntry(id);
		if (!entry) return [];
		id = entry.parentId;
		if (entry.type === "custom" && entry.customType === changeEntryType) return;
		if (entry.type !== "custom" || entry.customType !== entryType || !Array.isArray(entry.data)) continue;
		for (const item of entry.data) {
			if (typeof item?.path === "string" && isAbsolute(item.path) && typeof item.label === "string") {
				paths.push(item.path);
			}
		}
	}
	return paths;
}
