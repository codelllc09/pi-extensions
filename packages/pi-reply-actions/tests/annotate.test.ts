import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { feedbackDraft, reviews } from "../annotate.ts";

const reply = { id: "1234abcd", text: "Original **Markdown**" };
const comment = "# Message Feedback\n\nI've reviewed this message and have 1 piece of feedback:\n\n" +
	"## 1. (line 4) Feedback on: \"到曲院风荷\"\n> 附近有茶馆吗？\n\n---\n";
type Request = { requestId: string; respond: (r: unknown) => void };

function session(available = true) {
	const ui = { getEditorText: () => "draft", pasteToEditor: vi.fn(), notify: vi.fn() };
	const branch = [{ id: "bar" }];
	const ctx = { ui, sessionManager: { getBranch: () => branch } } as unknown as ExtensionContext;
	const off = vi.fn();
	const emit = vi.fn<(channel: string, req: Request) => void>();
	const on = vi.fn((_channel: string, _cb: (event: unknown) => void) => off);
	const review = reviews({ events: { on, emit } } as unknown as ExtensionAPI, ctx, available, vi.fn());
	const request = () => emit.mock.calls[0][1];
	return { ui, branch, on, off, emit, review, request };
}

afterEach(() => vi.useRealTimers());

it("sends the clicked Markdown and pastes one comment once with a short reference", () => {
	const { ui, on, review, request, emit } = session();
	vi.useFakeTimers();
	review.start("bar", reply);
	review.start("other", reply);
	expect(emit).toHaveBeenCalledTimes(1);
	expect(emit.mock.calls[0][0]).toBe("plannotator:request");
	expect(request()).toMatchObject({ action: "annotate-last", payload: { markdown: reply.text } });
	expect(review.state("bar")).toBe("opening");
	const opened = on.mock.calls[0][1];
	opened({ requestId: "another session" });
	expect(review.state("bar")).toBe("opening");
	opened({ requestId: request().requestId });
	expect(review.state("bar")).toBe("reviewing");
	expect(review.state("other")).toBe("ready");
	vi.advanceTimersByTime(90_000);
	expect(review.busy).toBe(true);
	const feedback = { status: "handled", result: { feedback: comment } };
	request().respond(feedback);
	request().respond(feedback);
	expect(ui.pasteToEditor).toHaveBeenCalledExactlyOnceWith("\n\n[reply:1234abcd]\n> L4 · 到曲院风荷\n\n附近有茶馆吗？\n");
	expect(review.busy).toBe(false);
	review.dispose();
});

it("preserves unrecognized feedback and does not duplicate a draft reference", () => {
	const multi = comment + "\nMore feedback\n> another note";
	expect(feedbackDraft("[reply:1234abcd]", reply.id, multi)).toBe("\n\n" + multi + "\n");
	expect(feedbackDraft("", reply.id, multi)).toBe("[reply:1234abcd]\n" + multi + "\n");
});

it("stays silent without Plannotator", () => {
	const missing = session(false);
	missing.review.start("bar", reply);
	expect(missing.emit).not.toHaveBeenCalled();
	expect(missing.review.state("bar")).toBe("absent");
	expect(missing.ui.notify).not.toHaveBeenCalled();
	expect(missing.on).not.toHaveBeenCalled();
	missing.review.dispose();
});

it("releases a stalled startup", () => {
	vi.useFakeTimers();
	const { review, request, ui } = session();
	review.start("bar", reply);
	vi.advanceTimersByTime(31_000);
	expect(review.busy).toBe(false);
	request().respond({ status: "handled", result: { feedback: "late" } });
	expect(ui.pasteToEditor).not.toHaveBeenCalled();
	review.dispose();
});

it("ignores closed reviews, empty feedback, errors and branch changes", () => {
	for (const response of [
		{ status: "handled", result: { exit: true, feedback: "ignored" } },
		{ status: "handled", result: { nothingToSend: true, feedback: "nothing" } },
		{ status: "handled", result: { feedback: "" } },
		{ status: "error", error: "unavailable" },
		{ status: "unavailable" },
	]) {
		const { review, request, ui } = session();
		review.start("bar", reply);
		request().respond(response);
		expect(ui.pasteToEditor).not.toHaveBeenCalled();
		expect(review.busy).toBe(false);
		review.dispose();
	}
	const { review, request, ui, branch } = session();
	review.start("bar", reply);
	branch.length = 0;
	request().respond({ status: "handled", result: { feedback: comment } });
	expect(ui.pasteToEditor).not.toHaveBeenCalled();
	review.dispose();
});

it("does not mix replies across instances or accept callbacks after shutdown", () => {
	const a = session();
	const b = session();
	a.review.start("bar", reply);
	b.review.start("bar", reply);
	a.review.dispose();
	expect(a.off).toHaveBeenCalledOnce();
	const result = { status: "handled", result: { feedback: comment } };
	a.request().respond(result);
	expect(a.ui.pasteToEditor).not.toHaveBeenCalled();
	expect(b.review.busy).toBe(true);
	b.request().respond(result);
	expect(b.ui.pasteToEditor).toHaveBeenCalledOnce();
	b.review.dispose();
});
