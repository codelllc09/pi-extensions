import { AssistantMessageComponent, initTheme, type SessionEntry, SkillInvocationMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { beforeAll, expect, it } from "vitest";
import { answerText, liveClock, transcript } from "../transcript.ts";

beforeAll(() => initTheme("dark", false));

function fixture() {
	const chat = new Container();
	const document = new Container();
	document.addChild(new Text("Header", 0, 0));
	document.addChild(chat);
	const index = transcript(document);
	function render(width = 80) {
		document.render(width);
		return index();
	}
	return { chat, document, render };
}

function answer(text: string) {
	type Message = Parameters<AssistantMessageComponent["updateContent"]>[0];
	return new AssistantMessageComponent({
		role: "assistant", content: [
			{ type: "thinking", thinking: "private trace" },
			{ type: "text", text },
		], stopReason: "stop",
	} as Message, true);
}

it("distinguishes identical live prompts, ignores tools and uses the last textual answer", () => {
	const { chat, render } = fixture();
	const prompt = "同一个问题";
	const first = new UserMessageComponent(prompt, undefined, 1, [], "abcd1234", "2026-01-01T00:00:00Z");
	chat.addChild(first);
	chat.addChild(answer("working"));
	chat.addChild(new Text("tool result ".repeat(60)));
	chat.addChild(answer("final"));
	chat.addChild(new UserMessageComponent(prompt));
	chat.addChild(answer("second"));
	const turns = render();
	expect(turns).toHaveLength(2);
	expect(turns[0]).toMatchObject({ prompt: first, row: 1, timestamp: "2026-01-01T00:00:00Z" });
	expect(turns.map(answerText)).toEqual(["final", "second"]);
	expect(render()).toBe(turns);
	expect(render(38)[1].row).toBeGreaterThan(turns[1].row);
	chat.clear();
	chat.addChild(new UserMessageComponent("another branch"));
	const replaced = render();
	expect(replaced).toHaveLength(1);
	expect(answerText(replaced[0])).toBe("");
	expect(replaced[0].question).toBe("another branch");
});

it("counts a skill and its explicit prompt only once without showing the skill body", () => {
	const { chat, render } = fixture();
	const skill = { name: "example", location: "skill.md", content: "internal instructions", userMessage: "ask" };
	chat.addChild(new SkillInvocationMessageComponent(skill));
	chat.addChild(new UserMessageComponent("ask"));
	chat.addChild(new SkillInvocationMessageComponent({ ...skill, userMessage: undefined }));
	expect(render().map(turn => turn.question)).toEqual(["ask", "/skill:example"]);
});

it("uses displayed rows when a custom chat renderer folds intermediate work", () => {
	const { chat, render } = fixture();
	const first = new UserMessageComponent("Same");
	const second = new UserMessageComponent("Same");
	const hidden = new Text("hidden".repeat(500));
	chat.children = [first, hidden, answer("first"), second, answer("second")];
	const visible = new Container();
	visible.children = chat.children.filter(child => child !== hidden);
	chat.render = width => visible.render(width);
	const turns = render();
	expect(turns.map(answerText)).toEqual(["first", "second"]);
	expect(turns[1].row).toBe(1 + first.render(80).length + visible.children[1].render(80).length);
});

it("uses real timestamps for live duplicates without searching past an unmatched turn", () => {
	const { chat, render } = fixture();
	for (const question of ["same", "same"]) chat.addChild(new UserMessageComponent(question));
	const turns = render();
	function entry(text: string, timestamp: string) {
		return { type: "message", timestamp, message: { role: "user", content: [{ type: "text", text }] } } as SessionEntry;
	}
	const time = liveClock(() => [entry("same", "one"), entry("", "image"), entry("same", "two")]);
	expect(time(turns, 0)).toBe("one");
	expect(time(turns, 1)).toBe("two");
	const mismatch = liveClock(() => [entry("same", "one"), entry("different", "two")]);
	expect(mismatch(turns, 0)).toBeUndefined();
});
