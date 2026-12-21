/** No device access. Exercise scoring and cleanup of explicitly started checks. */
import { getEventListeners } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { capture, compare } from "../scripts/mic-check.ts";
import { record } from "../src/audio/runtime.ts";

vi.mock("../src/audio/runtime.ts", () => ({ record: vi.fn(), transcribe: vi.fn() }));

afterEach(() => {
	vi.useRealTimers();
	vi.resetAllMocks();
});

it("counts substitutions, insertions and deletions without penalizing punctuation or letter case", () => {
	expect(compare("检查 ＡＰＩ。", "检查api")).toEqual({ errors: 0, length: 5 });
	expect(compare("提交修改", "提交[听不清]改")).toEqual({ errors: 1, length: 4 });
	expect(compare("运行测试", "请运行测试")).toEqual({ errors: 1, length: 4 });
	expect(compare("运行测试", "")).toEqual({ errors: 4, length: 4 });
});

it("releases only the cancelled recorder and stops the other after ten seconds", async () => {
	vi.useFakeTimers();
	vi.mocked(record).mockImplementation(() => {
		let stop!: () => void;
		let cancel!: () => void;
		const done = new Promise<void>((ok, fail) => {
			stop = vi.fn(() => ok());
			cancel = vi.fn(() => fail(new Error("cancelled")));
		});
		return { stop, cancel, done };
	});
	const first = new AbortController();
	const second = new AbortController();
	const a = capture("a.wav", first.signal);
	const b = capture("b.wav", second.signal);
	first.abort();
	await expect(a).rejects.toThrow("cancelled");
	await expect(capture("skip.wav", first.signal)).rejects.toMatchObject({ name: "AbortError" });
	expect(record).toHaveBeenCalledTimes(2);
	expect(vi.getTimerCount()).toBe(1);
	vi.advanceTimersByTime(10_000);
	await b;
	expect(vi.getTimerCount()).toBe(0);
	expect(getEventListeners(second.signal, "abort")).toHaveLength(0);
	expect(vi.mocked(record).mock.results[0].value.stop).not.toHaveBeenCalled();
	expect(vi.mocked(record).mock.results[1].value.stop).toHaveBeenCalledOnce();
});
