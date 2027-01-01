**English** · [简体中文](./docs/README.zh-CN.md)

# pi-taskwatcher

Track batch jobs in the pi footer, move long bash commands to the background
and schedule one-time reminders with `/wake`.

```text
✓ Convert 153/153 100%   ◆ Transcribe 16/153 10% · 3.4h left
```

![Task progress chips in the Pi footer](./docs/images/footer.png)

## Install

```bash
pi install npm:pi-taskwatcher
```

## Track a task

The agent uses `task_progress` to create a task (`set`), advance it (`bump`),
finish it (`done`) or delete its status file (`remove`). The `set` result shows
how to report progress from a running script.
With isolation enabled, `done` assigns a newly created task to the current session.
Both the tool and the CLI accept a new label when marking a task complete.

By default the footer shows this session's three most recently updated tasks.
A check mark means complete. After 3 minutes without updates, unfinished tasks
show `stale`. After 5 minutes, pi reminds the agent once per update.
After 30 minutes, tasks leave the footer. Hidden tasks can still trigger reminders.

| Command | Action |
| --- | --- |
| `/task-status` | Refresh the footer and list tasks across sessions, including hidden tasks and problem files |
| `/task-status claim <id>` | Assign an ownerless task to this session |
| `/task-status release <id>` | Remove the owner |
| `/task-status clear` | **Delete all JSON files in the status directory across sessions**. If the directory is unreadable, the command reports an error. |

Session isolation filters the footer and reminders. Use unique IDs across
sessions because the agent's `set` can replace another session's task.
If sessions claim the same ownerless task at once, only one succeeds.
Rebinding the same session preserves pending updates and reminder history.
Switching sessions refreshes the footer, even when the new session has no tasks.
Closing a session or changing its ID cancels pending task changes and
reminders, even between SDK bindings. Published changes stay in place.
Tasks created before the new session binds start without an owner.
Until binding, `/task-status` lists tasks without updating the footer,
claiming tasks or sending reminders.
With isolation enabled, `PI_TASK_SHOW_OWNERLESS=1` lets the winning session send a reminder.

### Report progress from a script

Run these examples from the package directory with `PI_SESSION_ID` set to
the owning session ID. The optional `sync` step counts entries in an existing
JSON array or object. Add `--only-ok` to count only entries with `"ok": true`.

```bash
python3 scripts/task_status.py bump --id asr --label Transcribe --total 153 --owner "$PI_SESSION_ID"
python3 scripts/task_status.py set  --id asr --done 16 --total 153 --note "3.4h left"
python3 scripts/task_status.py sync --id asr --total 153 --done-file out/_done.json
python3 scripts/task_status.py done --id asr
```

On Windows use `python` instead of `python3`; the `set` result prints the
interpreter and quoted script path for the current platform.

The CLI and pi share a per-task lock on the same machine. The CLI preserves
the owner. Set it before using `sync`, which reads the results file after locking.
On Windows both writers briefly retry replacing a busy status file under the lock.

Positive increments stop at a known total. They and `done` preserve any excess count.
If the total is unknown, `done` uses the supplied total or the current count.
At `0/0`, supply a positive total to finish.

### Write JSON directly

Direct writes bypass the task lock. Use them only when no other writer updates the task.
pi checks `~/.pi/agent/status/<id>.json` every 5 seconds by default.
Use an ID matching `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`.

```json
{"id":"asr","label":"Transcribe","done":16,"total":153,"note":"3.4h left"}
```

Claim this example with `/task-status claim asr`. Preserve `owner` and set
`updated` to the current Unix time in seconds. Write a temporary file in the
same directory and rename it. Without `updated`, tasks never age out or
trigger reminders.

## Autobg

On Windows, run the process commands in silence reminders in Git Bash.

By default, bash commands move to the background after 2 minutes or when a
shorter explicit timeout expires. Press Esc to stop a foreground command.
For background tasks, use `/autobg` or read `~/.pi/agent/bg/<id>.log`.
Removing a status file leaves the command running. Autobg keeps the log and
completion notification and does not recreate the file.
If the task lock times out at exit, autobg retries the final status write
once after 1 second. The completion notification does not wait for the retry.

- Each log is limited to 64 MiB by default. On overflow, autobg warns once
  and marks the cut. The command keeps running. When both pipes close, autobg
  writes the latest output (up to 32 KiB) after the marker, within the limit.
- After 30 minutes without stdout or stderr, the agent gets a reminder.
  On shell exit the original session receives the exit code, duration and
  recent output if still open.
- In pi 1.10.0 and 1.11.0, autobg pauses delivery when extension shutdown
  starts, even if other extensions take time to close. Quitting pi, switching
  sessions or forking cancels unsent notices for the original session,
  even during `/reload`.
- Background commands keep running during `/reload`. Autobg holds notices
  queued before and during reload until all extensions finish loading.
  If reloads overlap, the last active instance sends them using its batch
  window. After 60 seconds without a handoff, autobg drops held notices
  and stops tracking the old commands.
- Run `PI_AUTOBG_BASH=off pi` to let pi or another extension handle bash.
  Autobg still watches for stalled commands but won't move them to the background.
- For watched tools, autobg warns after 3 minutes without progress and asks pi
  to abort the run after 10 minutes. Exempt tools with `PI_AUTOBG_NEVER_ABORT`.
  On supported hosts, open prompts pause the timer. Autobg also flags MCP
  servers without an explicit timeout.

**Use a dedicated log directory.** By default, cleanup deletes **all** `.log`
files there after 24 hours without changes. It skips logs still being written
and removes completed background task statuses after 1 hour without updates.

## Wake

Use `/wake` to schedule a one-time reminder in the current session.

```text
/wake 30m check the build result      # delay in seconds, minutes or hours
/wake 14:00 review the test run       # local time
/wake list                            # pending reminders
/wake cancel w1                       # cancel
```

By default, delays range from 60 seconds to 24 hours. A local time
that has passed or is within the minimum delay rolls over to tomorrow.
Closing the session cancels all pending reminders.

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
| `PI_TASK_SHOW_OWNERLESS` | `0` | Include ownerless tasks and try to claim them before a reminder |
| `PI_AUTOBG_BASH` | unset | Set to `off` to let pi or another extension handle bash |
| `PI_AUTOBG_DEMOTE_MS` | `120000` | Time before background handoff |
| `PI_AUTOBG_DIR` | `~/.pi/agent/bg` | Dedicated log directory |
| `PI_AUTOBG_TOUCH_S` | `30` | Background status and silence check interval |
| `PI_AUTOBG_BG_STUCK_S` | `1800` | Seconds without background output before a reminder |
| `PI_AUTOBG_CLEANUP` | `1` | Set to 0 to disable cleanup |
| `PI_AUTOBG_KEEP_DONE_MIN` | `60` | Completed status retention |
| `PI_AUTOBG_KEEP_LOG_H` | `24` | Log retention |
| `PI_AUTOBG_MAX_LOG_KB` | `65536` | Log size limit in KiB |
| `PI_AUTOBG_TICK_MS` | `5000` | Tool silence check interval |
| `PI_AUTOBG_STALL_S` | `180` | Silence before warning |
| `PI_AUTOBG_ABORT_S` | `600` | Silence before abort request |
| `PI_AUTOBG_NEVER_ABORT` | `—` | Exempt tools, comma-separated |
| `PI_AUTOBG_MAX_AUTO_ABORTS` | `2` | Abort attempts per tool |
| `PI_AUTOBG_MAX_STALL_NOTES` | `2` | Warnings per tool |
| `PI_AUTOBG_WAKE_BATCH_MS` | `2000` | Follow-up batch window (minimum 100 ms) |
| `PI_WAKE_MAX` | `5` | Pending alarms |
| `PI_WAKE_MIN_S` | `60` | Minimum delay |

For `PI_AUTOBG_ABORT_S` and `PI_AUTOBG_BG_STUCK_S`, values below 60 seconds
restore the defaults. Zero does not disable these checks.

## License

MIT — see [LICENSE](LICENSE).
