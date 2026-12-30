// Index Pi's last measured transcript. Reading rendered rows also covers unsaved live prompts.
import {
	AssistantMessageComponent, parseSkillBlock, type SessionEntry, SkillInvocationMessageComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { type Component, Container } from "@earendil-works/pi-tui";

export interface Turn {
	prompt: Component;
	row: number;
	question: string;
	timestamp?: string;
	answer?: AssistantMessageComponent;
}

export function transcript(document: Container) {
	let previous: Layout | undefined;
	let turns: Turn[] = [];
	return () => {
		const layout = measured(document);
		if (layout !== previous) {
			previous = layout;
			turns = layout ? readTurns(layout) : [];
		}
		return turns;
	};
}

export function answerText(turn: Turn): string {
	if (!turn.answer) return "";
	const message = lastMessage(turn.answer);
	const block = message?.content.find(part => part.type === "text" && part.text.trim());
	return block?.type === "text" ? block.text : "";
}

// Live components lack entry metadata. Match the displayed suffix in reverse order
// on demand so identical prompts remain separate. Never guess after a mismatch.
export function liveClock(getBranch: () => SessionEntry[]) {
	const times = new WeakMap<Component, string>();
	return (turns: Turn[], index: number) => {
		const { prompt } = turns[index];
		if (times.has(prompt)) return times.get(prompt);
		const branch = getBranch();
		let cursor = turns.length - 1;
		for (let i = branch.length - 1; i >= 0 && cursor >= index; i--) {
			const entry = branch[i];
			if (entry.type !== "message" || entry.message.role !== "user") continue;
			const content = entry.message.content;
			const text = typeof content === "string" ? content :
				content.map(part => part.type === "text" ? part.text : "").join("");
			if (!text) continue;
			const skill = parseSkillBlock(text);
			const question = skill ? skill.userMessage || "/skill:" + skill.name : text;
			const turn = turns[cursor--];
			if (turn.question !== question) return;
			times.set(turn.prompt, entry.timestamp);
		}
		return times.get(prompt);
	};
}

// Pi 1.10 caches flat child output. Pi 1.12 can keep a nested container unjoined.
// Keep knowledge of both cache formats and the message components' read-only fields here.
type Lines = readonly string[];
type Layout = {
	children: readonly Component[];
	parts?: readonly Lines[];
	entries?: readonly ({ kind: "lines"; lines: Lines } | { kind: "nested"; childLines: Layout })[];
	height?: number;
	lines?: Lines;
	joined?: Lines;
};

function measured(container: Container) {
	const layout = (container as unknown as { childLines?: Layout }).childLines;
	if (Array.isArray(layout?.children) && (layout.entries ?? layout.parts)?.length === layout.children.length) {
		return layout;
	}
}

// Only read already joined document lines. Never re-render the transcript on scroll.
export function renderedLines(document: Container) {
	const layout = measured(document);
	return layout?.lines ?? layout?.joined;
}

function readTurns(document: Layout) {
	const turns: Turn[] = [];
	function visit(component: Component, row: number) {
		const meta = component as unknown as { text?: string; timestamp?: string; skillBlock?: { name: string; userMessage?: string } };
		if (component instanceof UserMessageComponent && typeof meta.text === "string") {
			turns.push({ prompt: component, row, question: meta.text, timestamp: meta.timestamp });
		} else if (component instanceof SkillInvocationMessageComponent && meta.skillBlock && !meta.skillBlock.userMessage) {
			turns.push({ prompt: component, row, question: "/skill:" + meta.skillBlock.name, timestamp: meta.timestamp });
		} else if (component instanceof AssistantMessageComponent && turns.length &&
			lastMessage(component)?.content.some(part => part.type === "text" && part.text)) {
			turns[turns.length - 1].answer = component;
		}
	}

	// The document ends with the chat container, after the header and loaded resources.
	const chatIndex = document.children.length - 1;
	const chat = document.children[chatIndex];
	if (!(chat instanceof Container)) return turns;
	let row = 0;
	for (let i = 0; i < chatIndex; i++) row += height(document, i);
	const entry = document.entries?.[chatIndex];
	const lines = entry?.kind === "lines" ? entry.lines : document.parts?.[chatIndex];
	const layout = entry?.kind === "nested" ? entry.childLines : measured(chat);
	if (layout && (!lines || lines === layout.lines)) {
		for (let i = 0; i < layout.children.length; i++) {
			const size = height(layout, i);
			if (size > 0) visit(layout.children[i], row);
			row += size;
		}
	} else if (lines) {
		// A custom transcript renderer may fold rows. Match complete rendered prompts
		// in order, without asking hidden components to render or counting assistant zones.
		let offset = 0;
		for (const child of chat.children) {
			if (child instanceof UserMessageComponent) {
				const output = (child as unknown as { zoneLines?: { lines: Lines } }).zoneLines?.lines;
				if (!output?.length) continue;
				let start = lines.indexOf(output[0], offset);
				while (start >= 0 && !output.every((line, i) => lines[start + i] === line)) {
					start = lines.indexOf(output[0], start + 1);
				}
				if (start < 0) continue;
				visit(child, row + start);
				offset = start + output.length;
			} else if (child instanceof AssistantMessageComponent) {
				visit(child, 0);
			}
		}
	}
	return turns;
}

function height(layout: Layout, i: number) {
	const entry = layout.entries?.[i];
	if (entry?.kind === "nested") return entry.childLines.height ?? 0;
	return entry?.lines.length ?? layout.parts?.[i]?.length ?? 0;
}

function lastMessage(component: AssistantMessageComponent) {
	type Message = Parameters<AssistantMessageComponent["updateContent"]>[0];
	return (component as unknown as { lastMessage?: Message }).lastMessage;
}
