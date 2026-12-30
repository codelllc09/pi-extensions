// Append one read-only line to each final answer, ahead of any separate reply actions.
import {
	AssistantMessageComponent, type ExtensionAPI, type ExtensionContext, getMarkdownTheme, type Theme,
} from "@earendil-works/pi-coding-agent";
import { Container, type Component, Markdown, Spacer } from "@earendil-works/pi-tui";
import { formatStats, summarize } from "./stats.ts";
import { WorkingTimer } from "./working-timer.ts";

export default function turnStats(pi: ExtensionAPI) {
	let view: ReturnType<typeof attachStats> | undefined;
	const working = new WorkingTimer();
	function dispose() {
		working.stop();
		view?.dispose();
		view = undefined;
	}
	pi.on("session_shutdown", dispose);
	pi.on("turn_start", (_event, ctx) => working.start(ctx));
	pi.on("tool_execution_start", (event) => working.toolStart(event.toolCallId));
	pi.on("tool_execution_end", (event) => working.toolEnd(event.toolCallId));
	pi.on("agent_end", () => working.stop());
	pi.on("agent_settled", () => working.stop());
	pi.on("session_start", (_, ctx) => {
		dispose();
		if (ctx.mode !== "tui") return;
		ctx.ui.setWidget("turn-stats", (tui, theme) => {
			const document = tui.children[0];
			const chat = document instanceof Container ? document.children.at(-1) : undefined;
			if (chat instanceof Container) view = attachStats(chat, ctx.sessionManager, theme);
			return { render: () => [], invalidate() {} };
		});
		ctx.ui.setWidget("turn-stats", undefined);
		if (!view) ctx.ui.notify("Turn stats unavailable in this Pi layout.", "warning");
	});
}

type History = Pick<ExtensionContext["sessionManager"], "getLeafId" | "getBranch">;
type Message = Parameters<AssistantMessageComponent["updateContent"]>[0];
type State = { messageId?: string; lastMessage?: Message; isStreaming?: boolean };

export function attachStats(chat: Container, session: History, theme?: Theme) {
	const undo = new WeakMap<Component, () => void>();
	const actions = new WeakMap<Component, Container>();
	// Pi's Markdown blockquote supplies the border, quote color and italics.
	const style = getMarkdownTheme();
	if (theme) {
		style.italic = text => theme.italic(text);
		style.bold = text => theme.fg("warning", text);
	}
	let leaf: string | null | undefined;
	let totals: ReturnType<typeof summarize>;

	function current() {
		const id = session.getLeafId();
		if (leaf !== id) {
			totals = summarize(session.getBranch());
			leaf = id;
		}
		return totals;
	}

	// Pi rebuilds custom entries on resize. Use the current spacer so its
	// native layout and mouse hit targets always agree.
	function actionGap(answer: Component, lines: number) {
		const gap = actions.get(answer)?.children[0];
		if (gap instanceof Spacer) gap.setLines(lines);
	}

	function decorate(row: Component, before?: Component) {
		if (undo.has(row)) return;
		if (row instanceof AssistantMessageComponent) {
			const state = row as unknown as State;
			let quote: Markdown | undefined;
			let previous: string | undefined;
			function sourceFor(width: number) {
				const message = state.lastMessage;
				if (state.isStreaming || message?.stopReason !== "stop") return;
				const data = current();
				const stats = state.messageId ? data.byId.get(state.messageId) :
					data.byMessage.get(message) ?? data.byTime.get(message.timestamp);
				return stats && formatStats(stats, width);
			}
			const footer = {
				invalidate() { quote?.invalidate(); },
				render(width: number) {
					const source = sourceFor(width);
					actionGap(row, source ? 0 : 1);
					if (!source) return [];
					if (!quote || source !== previous) {
						quote = new Markdown(source, 1, 0, style);
						previous = source;
					}
					return ["", ...quote.render(width)];
				},
			};
			row.addChild(footer);
			undo.set(row, () => {
				actionGap(row, 1);
				row.removeChild(footer);
			});
			return;
		}
		const entry = (row as { entry?: { id: string; customType: string } }).entry;
		if (entry?.customType === "pi-reply-actions" && before instanceof AssistantMessageComponent && row instanceof Container) {
			actions.set(before, row);
			return;
		}
		if (entry?.customType !== "agent-summary") return;
		const render = row.render;
		const filtered = (width: number) => current().replaced.has(entry.id) ? [] : render.call(row, width);
		row.render = filtered;
		undo.set(row, () => { if (row.render === filtered) row.render = render; });
	}

	// Observe only this chat instance. Keep native layout and mouse handling intact.
	const original = Object.hasOwn(chat, "addChild") ? chat.addChild : undefined;
	function addChild(row: Component) {
		(original ?? Container.prototype.addChild).call(chat, row);
		decorate(row, chat.children.at(-2));
	}
	for (const [i, row] of chat.children.entries()) decorate(row, chat.children[i - 1]);
	chat.addChild = addChild;
	return {
		dispose() {
			if (chat.addChild === addChild) {
				if (original) chat.addChild = original;
				else Reflect.deleteProperty(chat, "addChild");
			}
			for (const row of chat.children) undo.get(row)?.();
		},
	};
}
