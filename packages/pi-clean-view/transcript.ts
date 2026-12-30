// Project the conversation into a second layout so mouse targets follow folded rows.
// The original chat children remain available to Pi, other extensions and Ctrl+O.
import {
	AssistantMessageComponent, BranchSummaryMessageComponent, CompactionSummaryMessageComponent,
	SkillInvocationMessageComponent, type Theme, ToolExecutionComponent, UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { Container, type Component, TuiAltScreen, type TUI } from "@earendil-works/pi-tui";
import { WorkTiming, WorkToggle } from "./work-toggle.ts";

export function attachTranscript(
	chat: Container, tui: Pick<TUI, "requestRender"> & { flash?(text: string): void }, theme?: Theme,
) {
	const layout = new Container();
	const render = chat.render;
	const handleMouse = chat.handleMouse;
	const projections = new WeakMap<AssistantMessageComponent, { source: Message; display?: Message }>();
	const revealed = new WeakSet<AssistantMessageComponent>();
	const buttons = new WeakMap<Component, WorkToggle>();
	const history: WorkToggle[] = [];
	let run: { rows: Container["children"]; start: number } | undefined;

	function draw(width: number) {
		const rows: Component[] = [];
		history.length = 0;
		let live = false;
		let turn: WorkToggle | undefined;
		let timing = new WorkTiming();

		// Insert a control only where there is actually something to reveal.
		function work(first: Component) {
			if (turn) return turn;
			turn = buttons.get(first);
			if (!turn) {
				turn = new WorkToggle(redrawTurn, theme);
				buttons.set(first, turn);
			}
			turn.timing = timing;
			history.push(turn);
			rows.push(turn);
			return turn;
		}

		for (const [index, row] of chat.children.entries()) {
			if (run?.rows === chat.children) live = index >= run.start;
			if (row instanceof UserMessageComponent || row instanceof SkillInvocationMessageComponent ||
				row instanceof BranchSummaryMessageComponent || row instanceof CompactionSummaryMessageComponent) {
				turn = undefined;
				timing = new WorkTiming();
			}
			if (row instanceof AssistantMessageComponent) {
				const state = row as unknown as AssistantState;
				// A compaction can replace the entire list mid-run. Replayed messages
				// carry entry IDs, whereas Pi creates live components without one.
				if (run && run.rows !== chat.children) live = !state.messageId;
				if (state.lastMessage && !live) {
					const { source, display } = project(row, state.lastMessage);
					timing.include(source, state.timestamp);
					if (display !== source && !work(row).expanded) {
						if (!display) continue;
						if (state.lastMessage !== display) row.updateContent(display);
						rows.push(row);
						continue;
					}
				}
				reveal(row, state);
			} else if (!live && isCompletedWork(row, timing)) {
				if (!work(row).expanded) continue;
			}
			rows.push(row);
		}
		layout.children = rows;
		return layout.render(width);
	}

	function redrawTurn(expanded: boolean) {
		// Follow-end can push a clicked control offscreen when a long turn reopens.
		if (expanded && tui instanceof TuiAltScreen && tui.isFollowingOutput) {
			const top = tui.viewportTop;
			tui.renderNow();
			if (tui.viewportTop > top) tui.scrollBy(top - tui.viewportTop);
		} else tui.requestRender();
	}

	function project(row: AssistantMessageComponent, message: Message) {
		// Reuse both views until Pi supplies a new message.
		const cached = projections.get(row);
		if (cached && (message === cached.display || message === cached.source)) return cached;
		const next = { source: message, display: answerOnly(message) };
		projections.set(row, next);
		return next;
	}

	function reveal(row: AssistantMessageComponent, state: AssistantState) {
		restore(row);
		// Reveal thinking once, then let the user toggle it normally.
		if (state.hideThinkingBlock && !revealed.has(row) && state.lastMessage?.content.some(b => b.type === "thinking")) {
			row.setHideThinkingBlock(false);
			revealed.add(row);
		}
	}

	function restore(row: AssistantMessageComponent) {
		const cached = projections.get(row);
		if (cached?.display && cached.display !== cached.source &&
			(row as unknown as AssistantState).lastMessage === cached.display) {
			row.updateContent(cached.source);
		}
	}

	function showAll(expanded: boolean) {
		for (const button of history) button.expanded = expanded;
		tui.requestRender();
	}

	const mouse = layout.handleMouse.bind(layout);
	chat.render = draw;
	chat.handleMouse = mouse;
	tui.requestRender();
	return {
		start() {
			if (run) return;
			run = { rows: chat.children, start: chat.children.length };
			showAll(false);
		},
		settle() {
			run = undefined;
			showAll(false);
		},
		toggle() {
			if (!history.length) return;
			const expanded = history.some(button => !button.expanded);
			tui.flash?.(expanded ? "History expanded" : "History folded");
			showAll(expanded);
		},
		dispose() {
			if (chat.render === draw) chat.render = render;
			if (chat.handleMouse === mouse) chat.handleMouse = handleMouse;
			for (const row of chat.children) {
				if (!(row instanceof AssistantMessageComponent)) continue;
				restore(row);
				if (revealed.has(row)) row.setHideThinkingBlock(true);
			}
		},
	};
}

// Pi 1.10 and 1.12 expose setters but no getters for these per-component fields.
type Message = Parameters<AssistantMessageComponent["updateContent"]>[0];
type AssistantState = { messageId?: string; lastMessage?: Message; hideThinkingBlock?: boolean; timestamp?: string };
type ToolState = { isPartial?: boolean; result?: { isError?: boolean } };

function isCompletedWork(row: Component, timing: WorkTiming): boolean {
	if (!(row instanceof Container)) return false;
	// pi-cc-extensions groups adjacent tools and adds a separate activity summary.
	// Leave partial results and unrelated groups alone.
	const { entry } = row as Container & {
		entry?: { type: string; customType: string; data?: { failed: number; durationMs: number; endedAt?: number } };
	};
	if (entry?.type === "custom" && entry.customType === "agent-summary" &&
		typeof entry.data?.failed === "number" && typeof entry.data.durationMs === "number") {
		// Prefer the recorded agent interval, which includes time outside the model requests.
		const { endedAt, durationMs } = entry.data;
		if (endedAt !== undefined && Number.isFinite(endedAt) && durationMs >= 0 && durationMs < endedAt) {
			timing.elapsed = durationMs;
		}
		return true;
	}
	const tools = row instanceof ToolExecutionComponent ? [row] : row.children;
	if (!tools.length) return false;
	for (const child of tools) {
		if (!(child instanceof ToolExecutionComponent)) return false;
		const tool = child as unknown as ToolState;
		if (tool.isPartial !== false || typeof tool.result?.isError !== "boolean") return false;
	}
	return true;
}

// Only pass display copies to Pi's component. Never edit the stored blocks or session.
function answerOnly(message: Message): Message | undefined {
	const { content, stopReason } = message;
	// An empty thinking block or a bare tool call renders no text of its own.
	if (!content.some(block => (block.type === "text" && block.text.trim()) ||
		(block.type === "thinking" && block.thinking.trim()))) return message;
	const hasFinal = content.some(block => phase(block) === "final_answer");
	if (!hasFinal && (stopReason === "toolUse" || stopReason === "stop") &&
		content.some(block => block.type === "toolCall")) return undefined;
	const answer = content.filter(block => block.type === "thinking" ? !block.thinking.trim() :
		!hasFinal || phase(block) !== "commentary");
	return answer.length === content.length ? message : { ...message, content: answer };
}

// A Responses message can contain both commentary and a separately marked answer.
function phase(block: Message["content"][number]): unknown {
	if (block.type !== "text" || !block.textSignature?.startsWith("{")) return;
	try {
		const signature = JSON.parse(block.textSignature);
		if (signature.v === 1 && typeof signature.id === "string") return signature.phase;
	} catch {
		// Other providers may supply opaque signatures.
	}
}
