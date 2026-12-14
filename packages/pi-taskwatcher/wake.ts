// pi registers /wake through the default export below.
// Each alarm sends one follow-up message. Session shutdown cancels pending alarms.

const envIssues: string[] = [];

// Empty or missing settings use the default. Report invalid nonempty values.
function envNum(name: string, def: number, min: number, max: number): number {
	const raw = process.env[name];
	if (raw === undefined || raw === "") return def;
	const n = Number(raw);
	if (!Number.isFinite(n) || n < min || n > max) {
		envIssues.push(`${name}=${raw} (want ${min}..${max}, default ${def})`);
		return def;
	}
	return n;
}

const MAX_WAKES = envNum("PI_WAKE_MAX", 5, 1, 50);
const MIN_DELAY_S = envNum("PI_WAKE_MIN_S", 60, 1, 86_400);
const MAX_DELAY_S = 86_400; // 24 h — session-scoped alarms, not a calendar

interface Wake {
	id: string;
	timer: ReturnType<typeof setTimeout>;
	atMs: number;
	setAtMs: number;
	msg: string;
	failedNotified: boolean;
}

// Return a timestamp or an error. The command handler adds the usage text.
function parseWhen(
	spec: string,
	nowMs: number,
	minS: number,
): { atMs: number } | { error: string } {
	const rel = /^(\d+)([smh])$/.exec(spec);
	if (rel) {
		const n = Number(rel[1]);
		const unitS = rel[2] === "s" ? 1 : rel[2] === "m" ? 60 : 3600;
		const delayS = n * unitS;
		if (delayS < minS) return { error: `delay ${spec} is below the ${minS}s floor` };
		if (delayS > MAX_DELAY_S) return { error: `delay ${spec} exceeds the 24h ceiling` };
		return { atMs: nowMs + delayS * 1000 };
	}
	const abs = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(spec);
	if (abs) {
		const d = new Date(nowMs);
		const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Number(abs[1]), Number(abs[2]));
		// Move a past or too-close time to tomorrow, including the exact minimum.
		// This shifts the date once. Only relative delays have a 24-hour limit.
		if (at.getTime() <= nowMs + minS * 1000) at.setDate(at.getDate() + 1);
		return { atMs: at.getTime() };
	}
	return {
		error: `cannot parse time "${spec}" — use <n>s|m|h (e.g. 30m) or HH:MM (e.g. 14:00)`,
	};
}

const fmtClock = (ms: number): string => {
	const d = new Date(ms);
	const p = (x: number) => String(x).padStart(2, "0");
	return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

// Show seconds for waits under an hour, then switch to hours and minutes.
const fmtDur = (s: number): string => {
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m${s % 60}s`;
	return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
};

// Include the UTC offset so a delayed message can be dated correctly.
const stampNow = (): string => {
	const d = new Date();
	const p = (x: number) => String(x).padStart(2, "0");
	const off = -d.getTimezoneOffset(); // minutes east of UTC (ISO sign)
	const sign = off >= 0 ? "+" : "-";
	const a = Math.abs(off);
	return (
		`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
		`T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
		`${sign}${p(Math.floor(a / 60))}:${p(a % 60)}`
	);
};

const fmtIn = (atMs: number): string => {
	const s = Math.max(0, Math.round((atMs - Date.now()) / 1000));
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.round(s / 60)}m`;
	return `${(s / 3600).toFixed(1)}h`;
};

export default function (pi: any) {
	// pi can load this module once for several sessions. Each needs its own alarms.
	const wakes = new Map<string, Wake>();
	let nextSeq = 1;
	let uiCtx: any;

	const notify = (ctx: any, msg: string, kind: "info" | "warning" | "error" = "info") => {
		try {
			ctx?.ui?.notify?.(msg, kind);
		} catch {
			/* notify itself must never throw into the caller */
		}
	};

	const hook = (event: string, detail?: unknown) => {
		const h = (globalThis as any).__wakeTestHook;
		if (typeof h === "function") {
			try {
				h(event, detail);
			} catch {
				/* test hook failures are not prod failures */
			}
		}
	};

	const fire = (w: Wake) => {
		wakes.delete(w.id);
		const elapsedS = Math.max(1, Math.round((Date.now() - w.setAtMs) / 1000));
		try {
			pi.sendUserMessage(
				// The timestamp shows when we sent the reminder. The duration includes timer delays.
				`⏰ [wake] ${w.msg} — queued at ${stampNow()}, ` +
					`${fmtDur(elapsedS)} after it was set. ` +
					"If the agent was busy this was queued and may be stale — " +
					"re-check the current state before acting.",
				{ deliverAs: "followUp" },
			);
			hook("fire", { id: w.id, msg: w.msg });
		} catch (e) {
			// no silent catch: announce once per wake
			if (!w.failedNotified) {
				w.failedNotified = true;
				notify(uiCtx, `[wake] delivering "${w.id}" failed: ${String(e).slice(0, 120)}`, "error");
				hook("fire-failed", { id: w.id });
			}
		}
	};

	const listText = (): string => {
		if (wakes.size === 0) return "no pending wake-ups";
		return [...wakes.values()]
			.sort((a, b) => a.atMs - b.atMs)
			.map((w) => `${w.id}  at ${fmtClock(w.atMs)} (in ${fmtIn(w.atMs)})  ${w.msg}`)
			.join("\n");
	};

	pi.on("session_start", async (_event: any, ctx: any) => {
		uiCtx = ctx;
		// Warn at startup if this host cannot deliver reminders.
		if (typeof pi.sendUserMessage !== "function") {
			notify(ctx, "[wake] sendUserMessage unavailable in this harness — wake-ups cannot be delivered", "warning");
		}
		if (envIssues.length > 0) {
			notify(ctx, `[wake] ignored invalid env: ${envIssues.join("; ")}`, "error");
		}
	});

	pi.on("session_shutdown", async () => {
		const n = wakes.size;
		for (const w of wakes.values()) clearTimeout(w.timer);
		wakes.clear();
		if (n > 0) {
			notify(uiCtx, `[wake] session ended — discarded ${n} pending wake-up(s); /wake is session-scoped`, "warning");
			hook("discard", n);
		}
	});

	// /wake accepts a delay, a local time, list or cancel.
	const wakeCmd = {
		description: "Schedule a one-shot wake-up: /wake 30m <note> | HH:MM <note> | list | cancel <id>",
		handler: async (args: string, ctx: any) => {
			if (!uiCtx) uiCtx = ctx; // command may run before session_start in harnesses
			const parts = (args ?? "").trim().split(/\s+/).filter(Boolean);

			if (parts.length === 0 || parts[0] === "list") {
				notify(ctx, listText(), "info");
				return;
			}
			if (parts[0] === "cancel") {
				const id = parts[1] ?? "";
				const w = wakes.get(id);
				if (!w) {
					notify(ctx, `[wake] no such wake "${id || "?"}" — try /wake list`, "error");
					hook("reject", `cancel:${id || "?"}`);
					return;
				}
				clearTimeout(w.timer);
				wakes.delete(id);
				hook("cancel", id);
				notify(ctx, `[wake] cancelled "${id}" (${w.msg})`, "info");
				return;
			}

			const spec = parts[0];
			const msg = parts.slice(1).join(" ") || "scheduled wake-up";
			const parsed = parseWhen(spec, Date.now(), MIN_DELAY_S);
			if ("error" in parsed) {
				notify(ctx, `[wake] ${parsed.error}\nusage: /wake <n>s|m|h <note> · /wake HH:MM <note> · /wake list · /wake cancel <id>`, "error");
				hook("reject", spec);
				return;
			}
			if (wakes.size >= MAX_WAKES) {
				notify(ctx, `[wake] ${wakes.size} pending wake-up(s) already at the PI_WAKE_MAX=${MAX_WAKES} cap — cancel one first (/wake list)`, "error");
				hook("reject", "cap");
				return;
			}
			const id = `w${nextSeq++}`;
			const atMs = parsed.atMs;
			const w: Wake = {
				id,
				timer: setTimeout(() => fire(w), Math.max(0, atMs - Date.now())),
				atMs,
				setAtMs: Date.now(),
				msg,
				failedNotified: false,
			};
			w.timer.unref?.(); // a pending wake must never keep the process alive
			wakes.set(id, w);
			hook("set", { id, atMs });
			notify(ctx, `[wake] ${id} will fire at ${fmtClock(atMs)} (in ${fmtIn(atMs)}): ${msg}`, "info");
		},
	};
	pi.registerCommand("wake", wakeCmd);

	// Let tests check the parser without waiting for a timer.
	const g = globalThis as any;
	if (!g.__wakeTestHookParse) g.__wakeTestHookParse = parseWhen;
}
