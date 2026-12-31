import { afterEach, describe, expect, it, vi } from "vitest";

const compactMock = vi.hoisted(() => vi.fn());
vi.mock("@earendil-works/pi-coding-agent", () => ({ compact: compactMock }));

import moderationGuard, {
	buildFallbackNotice,
	fallbackCandidates,
	isInterruptionError,
	parseFallbackModels,
	type ContextEntryLike,
} from "../index.ts";

const ENV = "PI_MODERATION_FALLBACK_MODELS";
const originalEnv = process.env[ENV];

afterEach(() => {
	if (originalEnv === undefined) delete process.env[ENV];
	else process.env[ENV] = originalEnv;
	compactMock.mockReset();
});

const text = (value: string) => ({ type: "text", text: value });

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

function interruptionEntries(errorMessage: string): ContextEntryLike[] {
	return [
		messageEntry("system", "system", "You are Pi."),
		messageEntry("user", "user", text("finish the long task")),
		messageEntry("error-entry", "assistant", [], { stopReason: "error", errorMessage }),
	];
}

function boundaryEvent(errorMessage: string) {
	return {
		type: "agent_before_settle",
		outcome: "error",
		entries: [],
		continue: false,
		context: { contextEntries: interruptionEntries(errorMessage) },
	};
}

interface SetupOptions {
	model?: { provider: string; id: string; name?: string };
	models?: Map<string, { provider: string; id: string }>;
	setModel?: (model: { provider: string; id: string }) => Promise<boolean>;
}

function setup(options: SetupOptions = {}) {
	const handlers = new Map<string, (event: unknown, ctx?: unknown) => unknown>();
	const setModelCalls: Array<{ provider: string; id: string }> = [];
	const notifications: Array<{ message: string; type?: string }> = [];
	const pi = {
		on(event: string, handler: (event: unknown, ctx?: unknown) => unknown) {
			handlers.set(event, handler);
			return () => handlers.delete(event);
		},
		async setModel(model: { provider: string; id: string }) {
			setModelCalls.push(model);
			return options.setModel ? options.setModel(model) : true;
		},
		getThinkingLevel: () => "max",
	};
	moderationGuard(pi as never);

	const model = options.model ?? { provider: "mock", id: "primary", name: "Primary" };
	const models =
		options.models ??
		new Map([
			["mock/primary", { provider: "mock", id: "primary" }],
			["mock/backup", { provider: "mock", id: "backup" }],
		]);
	const ctx = {
		sessionManager: { getSessionId: () => "session-1" },
		model,
		modelRegistry: {
			find: (provider: string, id: string) => models.get(`${provider}/${id}`),
			getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "test", headers: { "x-test": "1", "x-drop": null } }),
		},
		ui: {
			notify: (message: string, type?: string) => {
				notifications.push({ message, type });
			},
		},
	};
	return { handlers, ctx, setModelCalls, notifications };
}

describe("parseFallbackModels", () => {
	it("returns an empty list when unset or blank", () => {
		expect(parseFallbackModels(undefined)).toEqual([]);
		expect(parseFallbackModels("   ")).toEqual([]);
	});

	it("parses ordered provider/modelId entries, keeping slashes inside model ids", () => {
		expect(
			parseFallbackModels(
				" minimax-cn/DeepSeek-Flash , openrouter/z-ai/glm-5.4 , bad, /x, a/, minimax-cn/DeepSeek-Flash ",
			),
		).toEqual([
			{ provider: "minimax-cn", modelId: "DeepSeek-Flash" },
			{ provider: "openrouter", modelId: "z-ai/glm-5.4" },
		]);
	});
});

describe("fallbackCandidates", () => {
	const a = { provider: "p", modelId: "a" };
	const b = { provider: "p", modelId: "b" };
	const c = { provider: "p", modelId: "c" };

	it("starts after the current model when it is listed", () => {
		expect(fallbackCandidates([a, b, c], a)).toEqual([b, c]);
		expect(fallbackCandidates([a, b, c], b)).toEqual([c]);
		expect(fallbackCandidates([a, b, c], c)).toEqual([]);
	});

	it("uses the whole list when the current model is not listed", () => {
		expect(fallbackCandidates([a, b, c], { provider: "q", modelId: "x" })).toEqual([a, b, c]);
	});
});

describe("isInterruptionError", () => {
	it.each([
		"Stream ended without finish_reason",
		"Anthropic stream ended before message_stop",
		"Provider finish_reason: content_filter",
		"The model refused to complete the request",
		"terminated: other side closed (UND_ERR_SOCKET)",
		"Connection error.",
		"Request timed out.",
		"429: quota reached",
		'500: {"code":"1234","message":"网络错误"}',
		'400 {"error":{"message":"input new_sensitive, messages[79]\'s content[1] image is sensitive"}}',
	])("matches %s", (message) => {
		expect(isInterruptionError(message)).toBe(true);
	});

	it.each([
		undefined,
		"",
		"Operation aborted",
		"Request was aborted",
		"Aborted after 3 retry attempts",
		"400 invalid_request_error: invalid tool call",
		"context length exceeded",
	])("ignores %s", (message) => {
		expect(isInterruptionError(message)).toBe(false);
	});
});

describe("buildFallbackNotice", () => {
	it("names raw provider/model ids, the reason and both languages", () => {
		const notice = buildFallbackNotice(
			{ provider: "mock", model: "primary" },
			{ provider: "other", model: "backup" },
			"Stream ended without finish_reason\nwith details",
		);
		expect(notice).toContain("[moderation-guard]");
		expect(notice).toContain("Provider mock (model primary)");
		expect(notice).toContain("Switching to provider other (model backup)");
		expect(notice).toContain("Stream ended without finish_reason with details");
		expect(notice).toContain("已切换到 other（模型 backup）并继续");
	});

	it("truncates very long errors on one line", () => {
		const notice = buildFallbackNotice(
			{ provider: "p", model: "a" },
			{ provider: "q", model: "b" },
			`line1\n${"x".repeat(400)}`,
		);
		const first = notice.split("\n")[0]!;
		expect(first.length).toBeLessThan(260);
		expect(first).toContain("…");
	});
});

describe("model fallback boundary", () => {
	it("stays inactive when the fallback env is unset", async () => {
		delete process.env[ENV];
		const { handlers, ctx, setModelCalls } = setup();
		const result = await handlers.get("agent_before_settle")!(
			boundaryEvent("Stream ended without finish_reason"),
			ctx,
		);
		expect(result).toBeUndefined();
		expect(setModelCalls).toEqual([]);
	});

	it("switches to the next configured fallback model, omits the failure and continues", async () => {
		process.env[ENV] = "mock/primary,mock/backup";
		const { handlers, ctx, setModelCalls } = setup();
		const result = (await handlers.get("agent_before_settle")!(
			boundaryEvent("Stream ended without finish_reason"),
			ctx,
		)) as { entries: Array<Record<string, unknown>>; continue: boolean };

		expect(setModelCalls).toEqual([{ provider: "mock", id: "backup" }]);
		expect(result.continue).toBe(true);
		expect(result.entries.map((entry) => entry.type)).toEqual(["context_edit", "custom_message"]);
		expect(result.entries[0]).toEqual({ type: "context_edit", targetId: "error-entry", replacement: null });
		expect(String(result.entries[1]!.content)).toContain("Provider mock (model primary)");
		expect(String(result.entries[1]!.content)).toContain("Switching to provider mock (model backup)");
		expect(result.entries[1]!.display).toBe(true);
	});

	it("advances down the chain as failures repeat", async () => {
		process.env[ENV] = "mock/primary,mock/b1,mock/b2";
		const models = new Map([
			["mock/primary", { provider: "mock", id: "primary" }],
			["mock/b1", { provider: "mock", id: "b1" }],
			["mock/b2", { provider: "mock", id: "b2" }],
		]);
		const { handlers, ctx, setModelCalls } = setup({ models });
		const handler = handlers.get("agent_before_settle")!;
		await handler(boundaryEvent("Stream ended without finish_reason"), ctx);
		ctx.model = { provider: "mock", id: "b1" };
		await handler(boundaryEvent("Stream ended without finish_reason"), ctx);
		ctx.model = { provider: "mock", id: "b2" };
		expect(await handler(boundaryEvent("Stream ended without finish_reason"), ctx)).toBeUndefined();
		expect(setModelCalls).toEqual([
			{ provider: "mock", id: "b1" },
			{ provider: "mock", id: "b2" },
		]);
	});

	it("skips models without credentials by trying the next candidate", async () => {
		process.env[ENV] = "mock/primary,mock/noauth,mock/backup";
		const models = new Map([
			["mock/primary", { provider: "mock", id: "primary" }],
			["mock/noauth", { provider: "mock", id: "noauth" }],
			["mock/backup", { provider: "mock", id: "backup" }],
		]);
		const { handlers, ctx, setModelCalls } = setup({
			models,
			setModel: async (model) => model.id === "backup",
		});
		const result = (await handlers.get("agent_before_settle")!(
			boundaryEvent("Connection error."),
			ctx,
		)) as { entries: Array<Record<string, unknown>> };
		expect(setModelCalls.map((model) => model.id)).toEqual(["noauth", "backup"]);
		expect(String(result.entries[1]!.content)).toContain("Switching to provider mock (model backup)");
	});

	it("does nothing when no configured fallback model exists", async () => {
		process.env[ENV] = "mock/primary,mock/missing";
		const { handlers, ctx, setModelCalls } = setup({ models: new Map() });
		expect(
			await handlers.get("agent_before_settle")!(boundaryEvent("Stream ended without finish_reason"), ctx),
		).toBeUndefined();
		expect(setModelCalls).toEqual([]);
	});

	it("ignores non-interruption errors and user aborts", async () => {
		process.env[ENV] = "mock/primary,mock/backup";
		const { handlers, ctx, setModelCalls } = setup();
		const handler = handlers.get("agent_before_settle")!;
		expect(await handler(boundaryEvent("400 invalid_request_error: invalid tool call"), ctx)).toBeUndefined();
		expect(await handler(boundaryEvent("Operation aborted"), ctx)).toBeUndefined();
		expect(setModelCalls).toEqual([]);
	});
});

describe("compaction fallback", () => {
	function compactEvent(overrides: Record<string, unknown> = {}) {
		const controller = new AbortController();
		return {
			type: "session_before_compact",
			preparation: { firstKeptEntryId: "keep-1", tokensBefore: 1000 },
			branchEntries: [],
			customInstructions: "focus",
			reason: "manual",
			willRetry: false,
			signal: controller.signal,
			...overrides,
		};
	}

	it("returns immediately when no fallback models are configured", async () => {
		delete process.env[ENV];
		const { handlers, ctx } = setup();
		const result = await handlers.get("session_before_compact")!(compactEvent(), ctx);
		expect(result).toBeUndefined();
		expect(compactMock).not.toHaveBeenCalled();
	});

	it("uses the current model first and returns its compaction result", async () => {
		process.env[ENV] = "mock/primary,mock/backup";
		const { handlers, ctx, notifications } = setup();
		compactMock.mockResolvedValueOnce({ summary: "from primary", firstKeptEntryId: "keep-1", tokensBefore: 1000 });
		const result = await handlers.get("session_before_compact")!(compactEvent(), ctx);
		expect(result).toEqual({
			compaction: { summary: "from primary", firstKeptEntryId: "keep-1", tokensBefore: 1000 },
		});
		expect(compactMock).toHaveBeenCalledTimes(1);
		const args = compactMock.mock.calls[0]!;
		expect(args[1]).toEqual({ provider: "mock", id: "primary" });
		expect(args[2]).toBe("test");
		expect(args[3]).toEqual({ "x-test": "1" });
		expect(args[4]).toBe("focus");
		expect(args[6]).toBe("max");
		expect(args[11]).toBe("session-1");
		expect(notifications).toEqual([]);
	});

	it("falls back to the next model when compaction fails and notifies", async () => {
		process.env[ENV] = "mock/primary,mock/backup";
		const { handlers, ctx, notifications } = setup();
		compactMock
			.mockRejectedValueOnce(new Error("content_filter"))
			.mockResolvedValueOnce({ summary: "from backup", firstKeptEntryId: "keep-1", tokensBefore: 1000 });
		const result = await handlers.get("session_before_compact")!(compactEvent(), ctx);
		expect(result).toEqual({
			compaction: { summary: "from backup", firstKeptEntryId: "keep-1", tokensBefore: 1000 },
		});
		expect(compactMock.mock.calls.map((call) => call[1])).toEqual([
			{ provider: "mock", id: "primary" },
			{ provider: "mock", id: "backup" },
		]);
		expect(notifications).toHaveLength(1);
		expect(notifications[0]!.message).toContain("mock (model backup)");
		expect(notifications[0]!.message).toContain("mock (model primary)");
	});

	it("returns undefined after all models fail so Pi can surface the original error", async () => {
		process.env[ENV] = "mock/primary,mock/backup";
		const { handlers, ctx } = setup();
		compactMock.mockRejectedValue(new Error("content_filter"));
		expect(await handlers.get("session_before_compact")!(compactEvent(), ctx)).toBeUndefined();
		expect(compactMock).toHaveBeenCalledTimes(2);
	});

	it("stops when the signal is aborted", async () => {
		process.env[ENV] = "mock/primary,mock/backup";
		const { handlers, ctx } = setup();
		const controller = new AbortController();
		compactMock.mockImplementationOnce(async () => {
			controller.abort();
			throw new Error("aborted");
		});
		const event = compactEvent({ signal: controller.signal });
		expect(await handlers.get("session_before_compact")!(event, ctx)).toBeUndefined();
		expect(compactMock).toHaveBeenCalledTimes(1);
	});
});
