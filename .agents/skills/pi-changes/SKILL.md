---
name: pi-changes
description: Maintain and test the local edit and write summary card in packages/pi-changes.
---

- Observe successful Pi edit and write calls per run. Never scan the worktree, inject a prompt, or save file contents in the card.
- Exclude only paths in this run’s committed `pi-artifacts` entries. Test full and partial overlap, older deliveries and standalone use.
- Use the final tool status at tool_execution_end and publish once at agent_settled. Test late failures and continuations.
- Keep snapshots bounded. Verify overlapping writes, temporary restores, unknown totals and the Pi 1.10/1.11 path rules.
- Test per-entry mouse toggles across tool expansion and resize. Show all rows in regular mode.
- Run `npm run typecheck -w pi-changes` and `npm test -w pi-changes`.
- Exercise edits, overwrites, reversions, failed tools, interleaved sessions and shutdown. Use isolated HOME and a fixture provider for folding and replay.
- Verify the same commit on Linux and Windows before merge.
