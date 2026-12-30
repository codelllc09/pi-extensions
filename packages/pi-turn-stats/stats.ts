// Derive statistics from the selected branch. Never append new entries or change message content.
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

type Stats = { tools: number; failed: number; tokens: number; finished?: number };

export function summarize(entries: readonly SessionEntry[]) {
	const byId = new Map<string, Stats>();
	const byMessage = new WeakMap<object, Stats>();
	const byTime = new Map<number, Stats | undefined>();
	const replaced = new Set<string>();
	let counts: Stats = { tools: 0, failed: 0, tokens: 0 };
	let last: Stats | undefined;

	for (const entry of entries) {
		if (entry.type === "compaction" || entry.type === "branch_summary" ||
			(entry.type === "message" && entry.message.role === "user")) {
			last = undefined;
			counts = { tools: 0, failed: 0, tokens: 0 };
			continue;
		}
		// Match only an actual activity summary for an answer we can display.
		if (entry.type === "custom" && entry.customType === "agent-summary" && last) {
			const data = entry.data as { durationMs?: number; failed?: number; endedAt?: number } | undefined;
			if (typeof data?.durationMs === "number" && typeof data.failed === "number") {
				if (data.endedAt && Number.isFinite(data.endedAt)) last.finished = data.endedAt;
				replaced.add(entry.id);
			}
		}
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role === "toolResult") {
			counts.tools++;
			if (message.isError) counts.failed++;
			continue;
		}
		if (message.role !== "assistant") continue;
		const tokens = message.usage?.totalTokens;
		if (Number.isFinite(tokens) && tokens > 0) counts.tokens += tokens;
		if (message.stopReason !== "stop" || message.content.some(c => c.type === "toolCall") ||
			!message.content.some(c => c.type === "text" && c.text.trim())) continue;

		const { timestamp, durationMs } = message;
		const end = durationMs === undefined ? Date.parse(entry.timestamp) : timestamp + durationMs;
		if (Number.isFinite(end) && end >= timestamp && end > 0) counts.finished = end;
		byId.set(entry.id, counts);
		byMessage.set(message, counts);
		// Pi assigns entry IDs on replay. A live component may instead contain a display copy.
		byTime.set(timestamp, byTime.has(timestamp) ? undefined : counts);
		last = counts;
		counts = { tools: 0, failed: 0, tokens: 0 };
	}
	return { byId, byMessage, byTime, replaced };
}

export function formatStats(stats: Stats, width: number) {
	const { tools, failed, tokens, finished } = stats;
	// One column of padding per side and two for the Markdown quote border.
	let room = width - 4;
	const shown: string[] = [];
	if (failed) {
		const failure = failed + " failed";
		if (failure.length > room) return "";
		shown.push("**" + failure + "**");
		room -= failure.length;
	}
	function fit(value: string, first = false) {
		const needed = value.length + (shown.length ? 3 : 0);
		if (!value || needed > room) return;
		room -= needed;
		if (first) shown.unshift(value);
		else shown.push(value);
	}
	if (tools) fit(tools + (tools === 1 ? " tool" : " tools"), true);
	if (tokens) fit(usage(tokens));
	if (finished) fit(completion(finished));
	return shown.length ? "> " + shown.join(" · ") : "";
}

function usage(tokens: number) {
	if (tokens < 1000) return tokens + (tokens === 1 ? " token" : " tokens");
	const thousands = Math.round(tokens / 100) / 10;
	return thousands < 1000 ? thousands + "k tokens" : Math.round(tokens / 100_000) / 10 + "M tokens";
}

function completion(ms: number) {
	const time = new Date(ms);
	if (!Number.isFinite(time.getTime())) return "";
	const date = (time.getMonth() + 1) + "/" + time.getDate();
	const hour = time.getHours();
	const minute = String(time.getMinutes()).padStart(2, "0");
	return "done " + date + " " + (hour % 12 || 12) + ":" + minute + (hour < 12 ? " AM" : " PM");
}
