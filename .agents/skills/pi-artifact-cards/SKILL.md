---
name: pi-artifact-cards
description: Maintain and test delivery and change cards in packages/pi-artifact-cards.
---

- Keep the prompt, parser and assistant-only display transform in sync. Never infer outputs from ordinary paths, edits or tool logs.
- Interleave ten deliveries with prose, lists, tables and code examples. Check every streamed prefix, invalid neighbors, closing notes and interruptions.
- Bind live transforms per assistant message. Check retries, reload and partial historical cards. Recover missing links and picker items without rewriting history.
- Test immediate expansion during session replay, double clicks across adjacent cards, resize, tool expansion, file deletion and identical clipped names. Show all rows in regular mode. Keep all entries available in the picker.
- Check all files, including folded ones, before sharing a folder link. Test long names alongside short ones.
- Suppress redundant labels at render time. Keep saved labels and link targets intact.
- Use one extension instance for both cards. Preserve the `pi-artifacts` and `pi-changes` entry types. Neither renderer should emit events or depend on a second plugin. Test leftover legacy renderers separately.
- Use only the current run's observations or a saved card for `new` and `modified`. Test creation, overwrites, missing evidence, contradictory labels and queued redelivery.
- Observe successful Pi edit and write calls. Use the final tool_execution_end status and publish once at agent_settled. Check late failures, reverts, continuations, overlapping writes and shutdown.
- Bound snapshots and totals. Never scan the worktree or persist file contents in cards. Test unknown totals and Pi 1.10/1.11 path rules.
- Exclude committed deliveries from this run. On replay, filter only the adjacent saved and recovered files. Check changed cwd, forks, partial overlaps and old entries.
- Exercise queued follow-ups, duplicate installations and a later turn_end hook replacing drafts. Check one card per reply live and on replay.
- Only interactive Pi sessions get the instruction. Persist cards as custom entries and read actions from the current branch.
- Run `npm run typecheck -w pi-artifact-cards` and `npm test -w pi-artifact-cards`.
- From the root, run `npm run test:cards` with `tui-test` on PATH. Add `-- --cli <pi-js-entry>` for another Pi version. The suite uses an isolated HOME, an offline provider and a stub opener. Check single-package install, reload and command discovery.
- Check file and directory link targets, launcher failures, clipboard, narrow widths, replay, missing files and two independent sessions.
- Before merging, test the same commit on Linux and Windows with real terminals, non-ASCII paths and spaces.
- Check the npm tarball for all runtime modules and both guides with their screenshots. Test installation in an empty profile.
