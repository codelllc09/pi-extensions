import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import sensitiveImageGuard, {
	buildNotice,
	describeImageSource,
	findFailedAssistant,
	findImageTarget,
	parseSensitiveImageError,
	planRecovery,
	type ContextEntryLike,
} from "../index.ts";

const SENSITIVE_ERROR =
	'400 {"type":"error","error":{"type":"invalid_request_error","message":"input new_sensitive, messages[79]\'s content[1] image is sensitive, please check your input (1026)"},"request_id":"07858264"}';

const text = (value: string) => ({ type: "text", text: value });
const image = (label: string) => ({ type: "image", data: `base64-${label}`, mimeType: "image/png" });

function messageEntry(
	id: string,
	role: string,
	content: unknown,
	extra: Record<string, unknown> = {},
): ContextEntryLike {
	const message = { role, content, ...extra };
	return {
		sourceEntry: { id, type: "message", message },
		messages: [message],
	};
}

/** Build a session whose provider-visible message[79].content[1] is bing.png. */
function sessionWithBing(): ContextEntryLike[] {
	const entries: ContextEntryLike[] = [];
	for (let index = 0; index < 79; index++) {
		if (index === 0) {
			entries.push(messageEntry("system", "system", "You are Pi."));
		} else if (index % 2 === 1) {
			entries.push(messageEntry(`user-${index}`, "user", text(`request ${index}`)));
		} else {
			entries.push(messageEntry(`assistant-${index}`, "assistant", [text(`reply ${index}`)], { stopReason: "stop" }));
		}
	}
	entries.push(
		messageEntry("bing-entry", "toolResult", [
			text("Read image file /tmp/pi-rust-memes/B/bing.png [image/png]\n[Image: original 1280x720]"),
			image("bing"),
		]),
	);
	entries.push(
		messageEntry("error-entry", "assistant", [], {
			stopReason: "error",
			errorMessage: SENSITIVE_ERROR,
		}),
	);
	return entries;
}

describe("parseSensitiveImageError", () => {
	it("parses the provider's message/content indices", () => {
		expect(parseSensitiveImageError(SENSITIVE_ERROR)).toEqual({ messageIndex: 79, contentIndex: 1 });
	});

	it("accepts a missing apostrophe and a typographic apostrophe", () => {
		expect(parseSensitiveImageError("messages[4] content[2] image is sensitive")).toEqual({
			messageIndex: 4,
			contentIndex: 2,
		});
		expect(parseSensitiveImageError("messages[7]’s content[0] image is sensitive")).toEqual({
			messageIndex: 7,
			contentIndex: 0,
		});
	});

	it("ignores unrelated provider errors", () => {
		expect(parseSensitiveImageError('400 {"error":{"message":"invalid tool call"}}')).toBeNull();
		expect(parseSensitiveImageError("messages[79]'s content[1] text is sensitive")).toBeNull();
		expect(parseSensitiveImageError(undefined)).toBeNull();
	});
});

describe("findImageTarget", () => {
	it("maps messages[N].content[M] to the projected message entry", () => {
		const target = findImageTarget(sessionWithBing(), { messageIndex: 79, contentIndex: 1 });
		expect(target?.targetId).toBe("bing-entry");
		expect(target?.contentIndex).toBe(1);
		expect(target?.source).toBe("/tmp/pi-rust-memes/B/bing.png");
		const content = target?.replacement?.content as unknown as Array<Record<string, unknown>>;
		expect(content.map((block) => block.type)).toEqual(["text", "text"]);
		expect(content[0]?.text).toContain("Read image file /tmp/pi-rust-memes/B/bing.png");
		expect(content[1]?.text).toContain("image removed");
		expect(JSON.stringify(content)).not.toContain("base64-bing");
	});

	it("keeps sibling text and removes only the flagged image block", () => {
		const entries = [
			messageEntry("user-multi", "user", [text("look"), image("a"), image("b")]),
		];
		const target = findImageTarget(entries, { messageIndex: 0, contentIndex: 1 });
		expect(target?.targetId).toBe("user-multi");
		const content = target?.replacement?.content as unknown as Array<Record<string, unknown>>;
		expect(content.filter((block) => block.type === "image")).toEqual([image("b")]);
		expect(content.some((block) => block.type === "text" && block.text === "look")).toBe(true);
	});

	it("falls back to the newest projected image when the index does not match", () => {
		const entries = [
			messageEntry("older-image", "user", [text("old"), image("old")]),
			messageEntry("newest-image", "toolResult", [text("Read image file /tmp/new.png"), image("new")]),
		];
		const target = findImageTarget(entries, { messageIndex: 99, contentIndex: 1 });
		expect(target?.targetId).toBe("newest-image");
		expect(target?.source).toBe("/tmp/new.png");
	});

	it("skips images already removed by a previous context edit", () => {
		const raw = messageEntry("bing-entry", "toolResult", [text("Read image file /tmp/bing.png"), image("bing")]);
		const edited: ContextEntryLike = {
			sourceEntry: raw.sourceEntry,
			messages: [{ role: "toolResult", content: [text("Read image file /tmp/bing.png"), text("[image removed]")] }],
		};
		const entries: ContextEntryLike[] = [
			messageEntry("older-image", "user", [text("old"), image("old")]),
			edited,
		];
		const target = findImageTarget(entries, { messageIndex: 1, contentIndex: 1 });
		expect(target?.targetId).toBe("older-image");
	});

	it("returns undefined when no projected image remains", () => {
		const entries = [
			messageEntry("user", "user", text("no images here")),
			messageEntry("edited", "toolResult", [text("Read image file /tmp/x.png"), text("[image removed]")]),
		];
		expect(findImageTarget(entries, { messageIndex: 1, contentIndex: 1 })).toBeUndefined();
	});
});

describe("describeImageSource", () => {
	it("extracts a read tool path, a pasted image path, and a bare absolute path", () => {
		expect(describeImageSource([text("Read image file /tmp/a/b.png [image/png]"), image("a")], 3, 1)).toBe(
			"/tmp/a/b.png",
		);
		expect(describeImageSource([text("[image: /tmp/clip-1.png] describe"), image("a")], 1, 1)).toBe(
			"/tmp/clip-1.png",
		);
		expect(describeImageSource([text("see C:\\pics\\meme.jpg"), image("a")], 2, 1)).toBe("C:\\pics\\meme.jpg");
	});

	it("falls back to the provider's message/content reference", () => {
		expect(describeImageSource([text("no path"), image("a")], 12, 1)).toBe("messages[12] content[1]");
	});
});

describe("planRecovery", () => {
	it("builds edits that drop the image, omit the failed attempt, and show a notice", () => {
		const plan = planRecovery(sessionWithBing(), { provider: "minimax-cn", model: "DeepSeek-Flash" });
		expect(plan).toBeDefined();
		expect(plan?.failed.entryId).toBe("error-entry");
		expect(plan?.edits).toEqual([
			{
				type: "context_edit",
				targetId: "bing-entry",
				replacement: {
					content: [
						text("Read image file /tmp/pi-rust-memes/B/bing.png [image/png]\n[Image: original 1280x720]"),
						text("[image removed: flagged as sensitive by the provider]"),
					],
				},
			},
			{ type: "context_edit", targetId: "error-entry", replacement: null },
			{
				type: "custom_message",
				customType: "moderation-guard",
				content: plan?.notice,
				display: true,
				details: {
					provider: "minimax-cn",
					model: "DeepSeek-Flash",
					source: "/tmp/pi-rust-memes/B/bing.png",
					targetId: "bing-entry",
				},
			},
		]);
	});

	it("names the actual provider id and model in the notice", () => {
		const notice = buildNotice("/tmp/pi-rust-memes/B/bing.png", "minimax-cn", "DeepSeek-Flash");
		expect(notice).toContain("[moderation-guard]");
		expect(notice).toContain("Provider minimax-cn (model DeepSeek-Flash)");
		expect(notice).toContain("/tmp/pi-rust-memes/B/bing.png");
		expect(notice).toContain("removed from the model context");
		expect(notice).toContain("原消息和原图仍保留在本会话中可查看");
	});

	it("ignores other errors and missing failed attempts", () => {
		const entries = sessionWithBing();
		delete entries[entries.length - 1]!.messages[0]!.errorMessage;
		expect(planRecovery(entries, { provider: "minimax-cn", model: "DeepSeek-Flash" })).toBeUndefined();

		const other = sessionWithBing();
		other[other.length - 1]!.messages[0]!.errorMessage = "400 overloaded";
		expect(planRecovery(other, { provider: "minimax-cn", model: "DeepSeek-Flash" })).toBeUndefined();
	});

	it("finds the last failed assistant attempt", () => {
		const entries = [
			messageEntry("old-error", "assistant", [], { stopReason: "error", errorMessage: "old" }),
			messageEntry("new-error", "assistant", [], { stopReason: "error", errorMessage: "new" }),
		];
		expect(findFailedAssistant(entries)).toEqual({ entryId: "new-error", errorMessage: "new" });
	});
});

describe("extension wiring", () => {
	type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

	function setup() {
		const handlers = new Map<string, Handler>();
		const pi = {
			on(event: string, handler: Handler) {
				handlers.set(event, handler);
				return () => handlers.delete(event);
			},
		} as unknown as ExtensionAPI;
		sensitiveImageGuard(pi);

		const ctx = {
			sessionManager: { getSessionId: () => "session-1" },
			model: { provider: "minimax-cn", id: "DeepSeek-Flash" },
		} as unknown as ExtensionContext;

		const boundaryEvent = (outcome: "error" | "completed") => ({
			type: "agent_before_settle",
			outcome,
			entries: [],
			continue: false,
			context: { contextEntries: sessionWithBing() },
		});

		return { handlers, ctx, boundaryEvent };
	}

	it("returns three drafts and requests continuation after a sensitive-image error", async () => {
		const { handlers, ctx, boundaryEvent } = setup();
		const result = (await handlers.get("agent_before_settle")!(boundaryEvent("error"), ctx)) as {
			entries: Array<{ type: string }>;
			continue: boolean;
		};
		expect(result.continue).toBe(true);
		expect(result.entries.map((entry) => entry.type)).toEqual([
			"context_edit",
			"context_edit",
			"custom_message",
		]);
	});

	it("leaves unrelated errors and completed runs untouched", async () => {
		const { handlers, ctx, boundaryEvent } = setup();
		const handler = handlers.get("agent_before_settle")!;
		expect(await handler(boundaryEvent("completed"), ctx)).toBeUndefined();

		const other = boundaryEvent("error");
		other.context.contextEntries[other.context.contextEntries.length - 1]!.messages[0]!.errorMessage = "400 quota";
		expect(await handler(other, ctx)).toBeUndefined();
	});

	it("stops after the retry limit and resets on a completed run or shutdown", async () => {
		const { handlers, ctx, boundaryEvent } = setup();
		const handler = handlers.get("agent_before_settle")!;
		for (let attempt = 0; attempt < 5; attempt++) {
			expect(await handler(boundaryEvent("error"), ctx)).toBeDefined();
		}
		expect(await handler(boundaryEvent("error"), ctx)).toBeUndefined();

		handlers.get("session_shutdown")!({ type: "session_shutdown" }, ctx);
		expect(await handler(boundaryEvent("error"), ctx)).toBeDefined();

		await handler(boundaryEvent("completed"), ctx);
		for (let attempt = 0; attempt < 5; attempt++) {
			expect(await handler(boundaryEvent("error"), ctx)).toBeDefined();
		}
		expect(await handler(boundaryEvent("error"), ctx)).toBeUndefined();
	});

	it("keeps recovery counters isolated per session", async () => {
		const { handlers, ctx, boundaryEvent } = setup();
		const handler = handlers.get("agent_before_settle")!;
		const otherCtx = {
			sessionManager: { getSessionId: () => "session-2" },
			model: { provider: "minimax-cn", id: "DeepSeek-Flash" },
		} as unknown as ExtensionContext;
		for (let attempt = 0; attempt < 5; attempt++) await handler(boundaryEvent("error"), ctx);
		expect(await handler(boundaryEvent("error"), ctx)).toBeUndefined();
		expect(await handler(boundaryEvent("error"), otherCtx)).toBeDefined();
	});
});
