// Show live elapsed time in Pi's working line while a turn is running.
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const TICK_MS = 1_000;

export function formatElapsed(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = total % 60;
	if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
	if (minutes > 0) return `${minutes}m ${seconds}s`;
	return `${seconds}s`;
}

export function workingMessage(elapsedMs: number): string {
	return `Working (${formatElapsed(elapsedMs)})`;
}

export class WorkingTimer {
	private timer: ReturnType<typeof setTimeout> | undefined;
	private startedAt: number | undefined;
	private ui: ExtensionContext["ui"] | undefined;
	private shown: string | undefined;

	start(ctx: ExtensionContext, now = Date.now()): void {
		if (ctx.mode !== "tui") return;
		this.ui = ctx.ui;
		this.startedAt ??= now;
		this.update(now);
		this.schedule();
	}

	stop(): void {
		if (this.timer !== undefined) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		this.startedAt = undefined;
		const ui = this.ui;
		this.ui = undefined;
		if (this.shown === undefined) return;
		this.shown = undefined;
		try {
			ui?.setWorkingMessage();
		} catch {
			// Session replaced or reloaded; its working row is gone already.
		}
	}

	private update(now: number): void {
		if (this.startedAt === undefined || !this.ui) return;
		const next = workingMessage(now - this.startedAt);
		if (next === this.shown) return;
		try {
			this.ui.setWorkingMessage(next);
			this.shown = next;
		} catch {
			this.abandon();
		}
	}

	private abandon(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
		this.startedAt = undefined;
		this.ui = undefined;
		this.shown = undefined;
	}

	private schedule(): void {
		if (this.timer !== undefined || this.startedAt === undefined) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.update(Date.now());
			this.schedule();
		}, TICK_MS);
		this.timer.unref?.();
	}
}
