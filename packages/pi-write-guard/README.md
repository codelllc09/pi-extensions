**English** · [简体中文](./docs/README.zh-CN.md)

# pi-write-guard

Blocks pi's `write` tool from overwriting an existing non-empty file the model
has not read this session — or that changed on disk after the last read.

```
write blocked: src/app.ts already exists (4120 bytes) and has not been read this
session. Read it first, then overwrite — or use edit for targeted changes.
```

Each session keeps its own read history. Starting or closing one leaves the
others' records intact. Late results from a previous session are ignored,
even if a tool call ID is reused.

## Why

`write` replaces a whole file with whatever the model holds in memory. With a
stale or partial view, whole sections vanish silently. Claude Code enforces
"write requires prior read"; this ports the rule to pi.

## Policy

Before overwriting an existing non-empty file, the model must have read,
written or edited it in this session. If the modification time moves more
than 1 ms in either direction, including after a restore, the model must
read it again. New and empty files always pass. The guard never blocks `edit`.

The guard follows Pi's handling of `file://` URLs, `~` and spaces in filenames.
Pi 1.10 strips one leading `@` and normalizes Unicode spaces. Pi 1.11 preserves
both. Windows also supports drive-letter and filename casing differences
and Git Bash, WSL and Cygwin drive paths.

For Pi 1.10 and 1.11, a successful read using a fallback Unicode spelling
counts only for the file Pi selected. If the target or its modification
time changes during the read, read it again before writing.

## Install

```bash
pi install ~/Work/pi-extensions/packages/pi-write-guard
```

Disable for a session: `PI_WRITE_GUARD=off`.
