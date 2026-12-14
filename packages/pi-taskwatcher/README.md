**English** · [简体中文](./docs/README.zh-CN.md)

# pi-taskwatcher

Track batch jobs in the pi footer, move long bash commands to the background
and schedule one-time reminders with `/wake`.

```text
✓ Convert 153/153 100%   ◆ Transcribe 16/153 10% · 3.4h left
```

## Install

```bash
pi install npm:pi-taskwatcher
```

## Track a task

The agent can call `task_progress` with `set` before starting a job. The result
shows how the job can report progress. Use `bump` to advance, `done` to finish
or `remove` to delete the status file.

Run these examples from the package directory with `PI_SESSION_ID` set to
the owning session ID. The optional `sync` step reads an existing JSON array
or object from `out/_done.json` and counts its entries.

```bash
python3 scripts/task_status.py bump --id asr --label Transcribe --total 153 --owner "$PI_SESSION_ID"
python3 scripts/task_status.py set  --id asr --done 16 --total 153 --note "3.4h left"
python3 scripts/task_status.py sync --id asr --total 153 --done-file out/_done.json
python3 scripts/task_status.py done --id asr
```

The Python CLI preserves an existing owner. `set`, `bump` and `done` can fill
a missing owner with `--owner`. Set it before using `sync`. `bump --by 0`
keeps the count. `sync --only-ok` counts entries with boolean `"ok": true`.

### Writing JSON directly

pi reads `~/.pi/agent/status/<id>.json` every 5 seconds by default. Use an ID
matching `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. Write a temporary file in the same
directory and rename it. Keep `owner` and update `updated` in Unix seconds.

```json
{"id":"asr","label":"Transcribe","done":16,"total":153,"note":"3.4h left"}
```

This minimal example needs `/task-status claim asr` under default isolation.
Without `updated`, it stays visible once claimed and cannot trigger a stall
reminder. Both `done` and `total` must be numbers. A missing `id` defaults
to the filename without `.json`.

Only the CLI uses `.task_status.lock`. Use one writer per task. CLI updates
report unreadable or invalid files and leave them intact. CLI `ls` still lists
healthy tasks and exits nonzero on errors.

## Sessions and visibility

- `/task-status` lists tasks across sessions, including hidden tasks and problem
  files within the scan limit. **`/task-status clear` deletes all JSON files in
  the status directory across sessions.**
- `/task-status claim <id>` assigns an ownerless task to this session. It refuses
  another session's task. `/task-status release <id>` removes the owner.
  The agent can use the same actions via `task_progress`.
- With a session ID, the footer and watchdog default to this session's tasks.
  Isolation filters what you see and what triggers reminders. It does not
  restrict writes. Use unique IDs across sessions.
- With isolation active, the **agent tool** `set` assigns the current session
  on creation or replacement. `bump` assigns it only on creation. Updating
  an existing task with `bump` or `done` preserves its owner.
- Active ownerless tasks prompt a claim hint. Completed or hidden ones do not.
  `PI_TASK_SHOW_OWNERLESS=1` includes ownerless tasks and attempts to claim
  them before a reminder. Without a session ID or with `PI_TASK_ISOLATION=0`,
  the footer and watchdog consider all tasks.

## Progress and reminders

The footer shows the three most recently updated eligible tasks by default.
A check mark means complete. Unfinished tasks show `stale` after 180 seconds
without updates. After 30 minutes the task disappears from the footer.

The watchdog still checks hidden tasks. By default, after 5 minutes without
an update it queues a `followUp` for an unfinished task. It sends at most one
per refresh and waits for a changed `updated` value before reminding again.
Autobg handles `kind: "bg"` tasks separately.

Queued reminders include the local time and UTC offset when created.
Check the current task state before acting on a delayed message.

Pi's `followUpMode` controls how it drains queued follow-ups. The default is
`"one-at-a-time"`. Set `"followUpMode": "all"` in `~/.pi/agent/settings.json`
to deliver queued follow-ups together. `steeringMode` applies to steering messages.

Autobg batches follow-ups for `PI_AUTOBG_WAKE_BATCH_MS` (default 2 s).
It sends the current batch before another notice would push it past 12,000
characters, on shutdown, or at turn end when messages are pending.
A single notice is never split.
Steering messages bypass batching.

## Autobg

Use `/autobg` to list running background bash tasks.

Bash commands start in the foreground. A running command moves to the
background after `PI_AUTOBG_DEMOTE_MS` (default 120 s) or an earlier explicit
timeout. Esc can stop it in the foreground. After handoff, output goes to
`~/.pi/agent/bg/<id>.log`. The original session receives the exit code, duration
and log tail if still open. The final status is saved even after session shutdown.

While the session is open, autobg checks the log size. If it stays unchanged
for `PI_AUTOBG_BG_STUCK_S` (default 30 min), autobg sends one reminder.
A change in size allows another reminder.

**Tool silence.** For watched tools, each progress update restarts the clock.
After `PI_AUTOBG_STALL_S` (default 180 s) of silence, autobg warns the user
and sends a steering message. After `PI_AUTOBG_ABORT_S` (default 600 s),
it requests that pi abort the run. `PI_AUTOBG_NEVER_ABORT` exempts named tools
from automatic aborts. Each tool has separate limits for stall warnings
(`PI_AUTOBG_MAX_STALL_NOTES`, default 2) and abort attempts
(`PI_AUTOBG_MAX_AUTO_ABORTS`, default 2).

Autobg checks MCP servers at session start and when the registry changes.
It reports each server missing an explicit `config.timeout` once per extension
instance. Pi 1.10.0 defaults to 60 s.

On hosts with `ui_prompt_start` and `ui_prompt_end`, an open `ctx.ui` prompt
pauses stall notices and auto-abort for all watched tools. Silence is timed
from dismissal. Background bash checks and MCP timeouts are unchanged.

**Defer mode.** With `PI_AUTOBG_BASH=off` or `pi --gondolin`, pi or another
extension runs bash. Autobg checks for silence without moving commands to the
background. MCP timeout notices still apply.

Cleanup runs 30 seconds after session start and hourly thereafter. By default
it removes completed `bg-*.json` files with `kind: "bg"` last updated over
60 minutes ago and **all** `.log` files last modified over 24 hours ago in the
log directory. Use a dedicated log directory.

## Wake

Use `/wake` to schedule a one-time follow-up in the current session.

```text
/wake 30m check the build result      # delay in seconds, minutes or hours
/wake 14:00 review the test run       # local time
/wake list                            # pending wakes
/wake cancel w1                       # cancel
```

Relative delays range from `PI_WAKE_MIN_S` (default 60 s) to 24 hours.
A local time at or before now plus that minimum moves to tomorrow.
The extension keeps up to `PI_WAKE_MAX` pending alarms (default 5) in memory.
Session shutdown cancels them and reports how many were discarded.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PI_TASK_STATUS_DIR` | `~/.pi/agent/status` | Status directory |
| `PI_TASK_MAX` | `3` | Footer task limit |
| `PI_TASK_REFRESH_MS` | `5000` | Poll delay (minimum 500 ms) |
| `PI_TASK_HIDE_MIN` | `30` | Hide after this many minutes |
| `PI_TASK_STALE_SEC` | `180` | Show stale after this many seconds |
| `PI_TASK_WAKE` | `1` | Set to 0 to disable stall reminders |
| `PI_TASK_WAKE_MIN` | `5` | Minutes before a stall reminder |
| `PI_TASK_MAX_FILE_KB` | `64` | Per-file scan limit in KiB |
| `PI_TASK_MAX_FILES` | `200` | Files per scan |
| `PI_TASK_ISOLATION` | `1` | Filter tasks by owner |
| `PI_TASK_SHOW_OWNERLESS` | `0` | Include ownerless tasks |
| `PI_AUTOBG_BASH` | unset | Set to `off` to defer bash |
| `PI_AUTOBG_DEMOTE_MS` | `120000` | Time before background handoff |
| `PI_AUTOBG_DIR` | `~/.pi/agent/bg` | Dedicated log directory |
| `PI_AUTOBG_TOUCH_S` | `30` | Background status and log check interval |
| `PI_AUTOBG_BG_STUCK_S` | `1800` | Unchanged log size threshold |
| `PI_AUTOBG_CLEANUP` | `1` | Set to 0 to disable cleanup |
| `PI_AUTOBG_KEEP_DONE_MIN` | `60` | Completed status retention |
| `PI_AUTOBG_KEEP_LOG_H` | `24` | Log retention |
| `PI_AUTOBG_TICK_MS` | `5000` | Tool silence check interval |
| `PI_AUTOBG_STALL_S` | `180` | Silence before warning |
| `PI_AUTOBG_ABORT_S` | `600` | Silence before abort request |
| `PI_AUTOBG_NEVER_ABORT` | `—` | Exempt tools, comma-separated |
| `PI_AUTOBG_MAX_AUTO_ABORTS` | `2` | Abort attempts per tool |
| `PI_AUTOBG_MAX_STALL_NOTES` | `2` | Warnings per tool |
| `PI_AUTOBG_WAKE_BATCH_MS` | `2000` | Follow-up batch window (minimum 100 ms) |
| `PI_WAKE_MAX` | `5` | Pending alarms |
| `PI_WAKE_MIN_S` | `60` | Minimum delay |

Both `PI_AUTOBG_ABORT_S` and `PI_AUTOBG_BG_STUCK_S` require at least 60 seconds.
Setting either to 0 triggers a startup warning and restores its default
(600 and 1800 seconds respectively).

## Tests

```bash
npm test
npm run check:arch
```

## License

MIT — see [LICENSE](LICENSE).
