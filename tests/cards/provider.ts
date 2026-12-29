// Supply only model events. Pi owns the prompt, tools, session entries and terminal.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { createAssistantMessageEventStream, getCurrentSystemPrompt, type AssistantMessage, type ToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Step = {
	question: string;
	tools?: [string, ToolCall["arguments"]][];
	reply: string;
	captureContext?: boolean;
	interrupt?: boolean;
	followUp?: Step;
};

export default function fixture(pi: ExtensionAPI) {
	const home = process.env.HOME!;
	const log = (event: object) => appendFileSync(join(home, "events"), JSON.stringify(event) + "\n");
	let queued: string | undefined;
	pi.on("message_end", ({ message }) => {
		if (!queued || message.role !== "assistant" || message.stopReason !== "stop") return;
		const question = queued;
		queued = undefined;
		pi.sendUserMessage(question, { deliverAs: "followUp" });
	});
	pi.on("agent_settled", (event, ctx) => log({ settled: true, aborted: event.aborted, mode: ctx.mode }));

	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	pi.registerProvider("local-cards", {
		api: "cards-test", apiKey: "offline", baseUrl: "http://127.0.0.1:1",
		models: [{
			id: "cards-fixture", name: "Cards fixture", reasoning: false, input: ["text"],
			contextWindow: 128000, maxTokens: 8192, cost,
		}],
		streamSimple(model, { messages }, options) {
			const first: Step = JSON.parse(readFileSync(join(home, "step.json"), "utf8"));
			if (first.captureContext) log({ messages });
			const user = messages.findLast(m => m.role === "user");
			const input = typeof user?.content === "string" ? user.content :
				user?.content.map(c => c.type === "text" ? c.text : "").join("");
			const prompt = getCurrentSystemPrompt(messages) ?? "";
			log({ input, declarations: prompt.includes(":artifact["), status: prompt.includes("status words") });
			const step = input === first.question ? first : first.followUp;
			if (!step || input !== step.question) throw new Error("Unexpected user message in offline test");
			queued = step.followUp?.question;
			const stream = createAssistantMessageEventStream();
			const message: AssistantMessage = {
				role: "assistant", api: model.api, model: model.id, provider: model.provider, content: [],
				usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
				stopReason: "pending", timestamp: Date.now(),
			};
			stream.push({ type: "start", partial: message });
			if (step.tools?.length && messages.at(-1)?.role === "user") {
				for (const [contentIndex, [name, args]] of step.tools.entries()) {
					const call: ToolCall = { type: "toolCall", name, id: "call-" + messages.length + "-" + contentIndex, arguments: args };
					message.content.push(call);
					stream.push({ type: "toolcall_start", contentIndex, partial: message });
					stream.push({ type: "toolcall_delta", contentIndex, partial: message, delta: JSON.stringify(args) });
					stream.push({ type: "toolcall_end", contentIndex, partial: message, toolCall: call });
				}
				message.stopReason = "toolUse";
				stream.push({ type: "done", reason: "toolUse", message });
				stream.end();
				return stream;
			}

			// Split declarations across chunks and let the real Escape key interrupt a partial reply.
			const block = { type: "text" as const, text: "" };
			message.content.push(block);
			stream.push({ type: "text_start", contentIndex: 0, partial: message });
			const abort = () => {
				message.stopReason = "aborted";
				stream.push({ type: "error", reason: "aborted", error: message });
				stream.end();
			};
			const reply = async () => {
				for (const delta of step.reply.match(/[\s\S]{1,23}/gu) ?? []) {
					if (options?.signal?.aborted) return abort();
					block.text += delta;
					stream.push({ type: "text_delta", contentIndex: 0, partial: message, delta });
					await setImmediate();
				}
				if (options?.signal?.aborted) return abort();
				if (step.interrupt) {
					options?.signal?.addEventListener("abort", abort, { once: true });
					log({ waitingForEscape: true });
					return;
				}
				stream.push({ type: "text_end", contentIndex: 0, content: block.text, partial: message });
				message.stopReason = "stop";
				stream.push({ type: "done", reason: "stop", message });
				stream.end();
			};
			void reply();
			return stream;
		},
	});
}
