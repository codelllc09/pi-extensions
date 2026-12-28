---
name: pi-changes
description: Maintain and test the local edit and write summary card in packages/pi-changes.
---

- Observe successful Pi edit and write calls per run. Never scan the worktree, inject a prompt, or save file contents in the card.
- Exclude only paths in this run’s committed `pi-artifacts` entries. Test full and partial overlap, older deliveries and standalone use.
- Use the final tool status at tool_execution_end and publish once at agent_settled. Test late failures and continuations.
- Keep snapshots bounded. Verify overlapping writes, temporary restores, unknown totals and the Pi 1.10/1.11 path rules.
- Keep `pi-changes:status` read-only and scoped to the requesting session. Test creation vs overwrite, missing evidence, shared buses and a queued redelivery after a committed card.
- On replay exclude saved and recovered paths only from the adjacent card. Check standalone mode, changed cwd, forks and duplicate installations.
- Test per-entry mouse toggles across tool expansion and resize. Double-click above a file card and check that nothing opens. Show all rows in regular mode.
- Run `npm run typecheck -w pi-changes` and `npm test -w pi-changes`.
- Exercise edits, overwrites, reversions, failed tools, interleaved sessions and shutdown.
- Run `npm run test:cards` from the root with `tui-test` on PATH for offline terminal, folding and replay coverage. Use `-- --cli <pi-js-entry>` for another Pi version.
- Verify the same commit on Linux and Windows before merge.
