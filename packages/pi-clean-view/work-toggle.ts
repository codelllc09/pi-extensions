// Keep the disclosure independent of footer statistics. Only its visible label responds to clicks.
import type { AssistantMessageComponent, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, type TuiMouseEvent, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export class WorkToggle implements Component {
	expanded = false;
	timing = new WorkTiming();
	private columns = 0;

	constructor(private readonly redraw: (expanded: boolean) => void, private readonly theme?: Theme) {}

	render(width: number) {
		const triangle = this.expanded ? "▾" : "▸";
		const icon = this.theme?.fg("accent", triangle) ?? triangle;
		const label = this.timing.label(width - 3);
		const text = label ? " " + (this.theme?.fg("muted", label) ?? label) : "";
		const line = truncateToWidth(" " + icon + text, width, "");
		this.columns = visibleWidth(line);
		return [line];
	}

	handleMouse(event: TuiMouseEvent) {
		if (event.type !== "click" || event.button !== "left" || event.x >= this.columns) return;
		this.expanded = !this.expanded;
		this.redraw(this.expanded);
		return { handled: true };
	}

	invalidate() {}
}

type Message = Parameters<AssistantMessageComponent["updateContent"]>[0];
const labels: Partial<Record<Message["stopReason"], string>> = {
	stop: "Completed", aborted: "Aborted", error: "Failed", length: "Truncated",
};

export class WorkTiming {
	private started?: number;
	private reason?: Message["stopReason"];
	elapsed?: number;

	include(message: Message, recordedAt?: string) {
		const { timestamp, durationMs } = message;
		this.reason = message.stopReason;
		this.elapsed = undefined;
		if (!Number.isFinite(timestamp) || timestamp <= 0) return;
		this.started ??= timestamp;
		// The interval across requests includes the time spent executing tools.
		const end = durationMs !== undefined ? timestamp + durationMs : recordedAt ? Date.parse(recordedAt) : NaN;
		if (Number.isFinite(end) && end >= this.started && end >= timestamp) this.elapsed = end - this.started;
	}

	label(space: number) {
		const status = this.reason && labels[this.reason];
		const time = this.elapsed === undefined ? "" : duration(this.elapsed);
		const full = status && time ? status + (this.reason === "stop" ? " in " : " after ") + time : status;
		return [full, time, status].find(value => value && value.length <= space) ?? "";
	}
}

function duration(ms: number) {
	if (ms < 1000) return "<1s";
	const total = Math.floor(ms / 1000);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor(total / 60) % 60;
	const seconds = total % 60;
	return (hours ? hours + "h" : "") + (minutes ? minutes + "min" : "") + (seconds ? seconds + "s" : "");
}
