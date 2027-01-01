# Changelog

## 0.6.5 (2026-12-25)

### Fixed

- Isolate task listings and pending writes before the SDK session binds, and
  keep same-session rebindings working.
- Stop pending task changes and reminders when a session closes or changes ID.
- Report unreadable status directories during `/task-status clear`.
- Wait for a fresh poll before returning task tool results.

## 0.6.4 (2026-12-24)

### Changed

- Cap each background log at 64 MiB and preserve recent output after
  truncation.
- Keep background command notices across `/reload`, batch follow-ups, and
  cancel unsent notices when a session closes.
- Pause autobg when Pi starts shutting down extensions.

### Fixed

- Fix Windows Git Bash command transport, CLI encoding, abort behavior and
  command hints.

## 0.6.3 (2026-12-15)

### Changed

- Serialize task claims across sessions and share per-task locks between the
  Python CLI and Pi.
- Isolate autobg state and pending wake reminders by session.

### Fixed

- Protect CLI updates and correct progress counts; preserve progress during
  `sync` and completion.
- Respect removed status files and completion metadata, and retry a busy final
  background status write on Windows.

## 0.6.2 (2026-12-12)

### Fixed

- Pause autobg silence tracking and approval aborts while a Pi prompt is open;
  restart silence tracking when the prompt closes.

## 0.6.1 (2026-12-10)

### Fixed

- Read MCP server timeouts from Pi's config and report missing timeouts at
  info level.

## 0.6.0 (2026-11-29)

### Added

- Merge follow-up wake-ups that land close together.
- Hand a held wake over at turn end when user messages are waiting.

## 0.5.3 (2026-11-27)

### Changed

- Metadata only: `repository`, `homepage`, and `bugs` now point to the
  monorepo; no code change.

## Earlier releases

- 0.5.2 and earlier: initial task progress tool and CLI, conversation
  isolation and claims, `/wake` reminders, and autobg bash auto-detach with
  hung-tool watchdog.
