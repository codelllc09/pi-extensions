**English** · [简体中文](./docs/README.zh-CN.md)

# pi-taskwatcher

Live progress chips in the Pi footer for **any background process** —
plus a watchdog that nudges the agent when a task stalls. Any language,
any machine, no Pi-side wiring: the job just writes a JSON file.

```
✓ Convert 153/153 100%   ◆ Transcribe 16/153 10% · 3.4h left
```

## Convention

Pi polls `~/.pi/agent/status/<id>.json` every 5 s by default. Write a temporary
file and rename it. With default isolation, new files without an `owner` need
`/task-status claim <id>` in the originating session to appear in the footer.

```json
{"id":"asr","label":"Transcribe","done":16,"total":153,"note":"3.4h left","updated":1761234567}
```

```bash
echo '{"id":"x","label":"L","done":1,"total":10,"updated":'$(date +%s)'}' \
  > ~/.pi/agent/status/x.json
```

## CLI

Run these examples from the package directory with `PI_SESSION_ID` set.
Pass the session ID when creating the task. Later CLI updates preserve it.
For `sync`, set the owner on the task first.

```bash
python3 scripts/task_status.py bump --id asr --label Transcribe --total 153 --owner "$PI_SESSION_ID"
python3 scripts/task_status.py set  --id asr --done 16 --total 153 --note "3.4h left"
python3 scripts/task_status.py sync --id asr --total 153 --done-file out/_done.json
python3 scripts/task_status.py done --id asr
```

IDs must match `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. `bump --by 0` keeps the
count. `sync --only-ok` counts only array elements or object values with
boolean `"ok": true`.

The CLI serializes writes through `.task_status.lock` in the status directory.
Use one writer type per task. The extension and direct JSON writes do not
take this lock. Updates leave unreadable or invalid status files intact and
report an error. `ls` still lists healthy tasks and exits nonzero on errors.

## Rules

By default the footer shows up to three tasks, newest first. A check mark
means complete. Unfinished tasks show `stale` after 180 s without updates.
Tasks fade after 30 min. `/task-status` includes hidden tasks and problem
files up to the scan limit. `/task-status clear` deletes JSON files across sessions.

## Agent tool

The agent can use `task_progress` to set, bump, complete, remove, claim or release
a task. The `set` result includes examples for updating progress from a script.

## Conversation isolation

With a session ID and default settings, the footer and watchdog use this
session's tasks. `set` stamps the session ID on a new or replacement task.
`bump` sets it only when creating a task. Preserve `owner` in direct JSON updates.

Active ownerless tasks trigger a claim hint. Finished or hidden ones stay in
`/task-status` without a hint. Use `/task-status claim <id>` or `task_progress`
with `action="claim"` for your own tasks. `PI_TASK_SHOW_OWNERLESS=1` includes
ownerless tasks and attempts to claim them before sending a reminder.
`PI_TASK_ISOLATION=0` disables filtering by owner.

## Watchdog

The watchdog checks unfinished tasks with an `updated` timestamp, including
tasks hidden from the footer. After `PI_TASK_WAKE_MIN` minutes without an
update (default 5), it sends a `followUp` reminder. A new timestamp allows
another reminder. Tasks marked `kind:"bg"` have their own checks in autobg.

Every queued notice (stale nudge, wake, autobg) stamps its build time —
local clock with an explicit UTC offset — because a queued message may reach
the agent long after it was built; the stamp lets it judge how stale the
"N min" figures in it really are.

Pi's `followUpMode` controls how it drains queued follow-ups. The default is
`"one-at-a-time"`. Set `"followUpMode": "all"` in `~/.pi/agent/settings.json`
to deliver queued follow-ups together. `steeringMode` applies to steering messages.

Autobg batches follow-ups for `PI_AUTOBG_WAKE_BATCH_MS` (default 2 s).
It sends the current batch before another notice would push it past 12,000
characters, on shutdown, or at turn end when messages are pending.
Steering messages bypass batching.

## Autobg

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

## Env

`PI_TASK_STATUS_DIR` · `PI_TASK_MAX` · `PI_TASK_REFRESH_MS` (floor 500 ms) ·
`PI_TASK_HIDE_MIN` · `PI_TASK_STALE_SEC` · `PI_TASK_WAKE` ("0" disables the
watchdog) · `PI_TASK_WAKE_MIN` · `PI_TASK_MAX_FILE_KB` · `PI_TASK_MAX_FILES` ·
`PI_TASK_ISOLATION` · autobg: `PI_AUTOBG_DEMOTE_MS` · `PI_AUTOBG_STALL_S` ·
`PI_AUTOBG_ABORT_S` · `PI_AUTOBG_MAX_AUTO_ABORTS` ·
`PI_AUTOBG_NEVER_ABORT` (comma-separated tool names) · `PI_AUTOBG_MAX_STALL_NOTES` ·
`PI_AUTOBG_BG_STUCK_S` · `PI_AUTOBG_WAKE_BATCH_MS` (minimum 100 ms) ·
`PI_AUTOBG_BASH` · `PI_AUTOBG_DIR` · wake: `PI_WAKE_MAX` (5) · `PI_WAKE_MIN_S` (60)

Both `PI_AUTOBG_ABORT_S` and `PI_AUTOBG_BG_STUCK_S` require at least 60 seconds.
Setting either to 0 triggers a startup warning and restores its default
(600 and 1800 seconds respectively).

## Guarantees

- Status polling uses asynchronous file access with limits on file size
  and the number of files read per refresh.
- The next poll is scheduled after the current refresh. The polling timer
  alone cannot keep the process alive.
- **Never fails silently** — problem files (persistently corrupt,
  oversized, wrong schema) are counted, announced once, and listed by
  `/task-status`; refresh failures and watchdog delivery failures are
  announced; invalid env is reported; the CLI exits non-zero with a message
  on misuse (e.g. bumping an unknown task).

## Install

```bash
pi install npm:pi-taskwatcher
```

## Tests

```bash
npm test
```

## License

MIT — see [LICENSE](LICENSE).
