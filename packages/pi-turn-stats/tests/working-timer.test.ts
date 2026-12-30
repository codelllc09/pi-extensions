import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkingTimer, formatElapsed, workingMessage } from "../working-timer.ts";

function fakeContext(mode = "tui", fail = false) {
	const setWorkingMessage = vi.fn(() => {
		if (fail) throw new Error("stale context");
	});
	return { ctx: { mode, ui: { setWorkingMessage } } as unknown as ExtensionContext, setWorkingMessage };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(2026, 0, 1, 0, 0, 0));
});
afterEach(() => vi.useRealTimers());

it("formats elapsed values compactly", () => {
	expect(formatElapsed(-5)).toBe("0s");
	expect(formatElapsed(12_900)).toBe("12s");
	expect(formatElapsed(61_000)).toBe("1m 1s");
	expect(formatElapsed(3_661_000)).toBe("1h 1m 1s");
	expect(workingMessage(3_000)).toBe("Working for 3s ( 3s ·  0s)");
	expect(workingMessage(20_000, 17_000)).toBe("Working for 20s ( 3s ·  17s)");
});

it("updates the working message every second and restores the default on stop", () => {
	const { ctx, setWorkingMessage } = fakeContext();
	const timer = new WorkingTimer();
	timer.start(ctx);
	expect(setWorkingMessage).toHaveBeenLastCalledWith("Working for 0s ( 0s ·  0s)");
	vi.advanceTimersByTime(3_000);
	expect(setWorkingMessage).toHaveBeenLastCalledWith("Working for 3s ( 3s ·  0s)");
	expect(setWorkingMessage).toHaveBeenCalledTimes(4);
	timer.stop();
	expect(setWorkingMessage).toHaveBeenLastCalledWith();
	setWorkingMessage.mockClear();
	vi.advanceTimersByTime(5_000);
	expect(setWorkingMessage).not.toHaveBeenCalled();
});

it("splits thinking and tool wall-clock time", () => {
	const { ctx, setWorkingMessage } = fakeContext();
	const timer = new WorkingTimer();
	timer.start(ctx);
	vi.advanceTimersByTime(1_000);
	timer.toolStart("t1");
	vi.advanceTimersByTime(2_000);
	timer.toolEnd("t1");
	vi.advanceTimersByTime(1_000);
	expect(setWorkingMessage).toHaveBeenLastCalledWith("Working for 4s ( 2s ·  2s)");
	timer.stop();
});

it("counts overlapping parallel tools once", () => {
	const { ctx, setWorkingMessage } = fakeContext();
	const timer = new WorkingTimer();
	timer.start(ctx);
	vi.advanceTimersByTime(1_000);
	timer.toolStart("a");
	vi.advanceTimersByTime(1_000);
	timer.toolStart("b");
	vi.advanceTimersByTime(1_000);
	timer.toolEnd("a");
	vi.advanceTimersByTime(1_000);
	timer.toolEnd("b");
	vi.advanceTimersByTime(1_000);
	expect(setWorkingMessage).toHaveBeenLastCalledWith("Working for 5s ( 2s ·  3s)");
	timer.stop();
});

it("resets tool accounting on stop and ignores tool events while inactive", () => {
	const { ctx, setWorkingMessage } = fakeContext();
	const timer = new WorkingTimer();
	timer.toolStart("early");
	timer.start(ctx);
	vi.advanceTimersByTime(2_000);
	timer.toolStart("t1");
	vi.advanceTimersByTime(1_000);
	timer.stop();
	timer.toolEnd("t1");
	timer.start(ctx);
	expect(setWorkingMessage).toHaveBeenLastCalledWith("Working for 0s ( 0s ·  0s)");
	vi.advanceTimersByTime(1_000);
	expect(setWorkingMessage).toHaveBeenLastCalledWith("Working for 1s ( 1s ·  0s)");
	timer.stop();
});

it("keeps one start time across turns until stop, then restarts at zero", () => {
	const { ctx, setWorkingMessage } = fakeContext();
	const timer = new WorkingTimer();
	timer.start(ctx);
	vi.advanceTimersByTime(2_000);
	timer.start(ctx);
	vi.advanceTimersByTime(1_000);
	expect(setWorkingMessage).toHaveBeenLastCalledWith("Working for 3s ( 3s ·  0s)");
	timer.stop();
	timer.start(ctx);
	expect(setWorkingMessage).toHaveBeenLastCalledWith("Working for 0s ( 0s ·  0s)");
	timer.stop();
});

it("ignores non-tui contexts and disables itself when the context is stale", () => {
	const rpc = fakeContext("rpc");
	const timer = new WorkingTimer();
	timer.start(rpc.ctx);
	expect(rpc.setWorkingMessage).not.toHaveBeenCalled();
	const stale = fakeContext("tui", true);
	timer.start(stale.ctx);
	vi.advanceTimersByTime(2_000);
	const calls = stale.setWorkingMessage.mock.calls.length;
	vi.advanceTimersByTime(2_000);
	expect(stale.setWorkingMessage.mock.calls.length).toBe(calls);
	timer.stop();
});

it("isolates two concurrent sessions", () => {
	const a = fakeContext();
	const b = fakeContext();
	const first = new WorkingTimer();
	const second = new WorkingTimer();
	first.start(a.ctx);
	second.start(b.ctx);
	vi.advanceTimersByTime(1_000);
	first.stop();
	vi.advanceTimersByTime(1_000);
	expect(a.setWorkingMessage).toHaveBeenLastCalledWith();
	expect(b.setWorkingMessage).toHaveBeenLastCalledWith("Working for 2s ( 2s ·  0s)");
	second.stop();
});
