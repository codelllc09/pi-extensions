---
name: pi-artifact-cards
description: Maintain and test delivery cards in packages/pi-artifact-cards.
---

- Keep the prompt, parser and assistant-only display transform in sync. Never infer outputs from ordinary paths, edits or tool logs.
- Prompt only for `:artifact[label]{path="..."}`. Test that `:artifact[label](path)` follows the same local path, deduplication and replay rules.
- Interleave ten deliveries with prose, lists, tables and code examples. Check every streamed prefix, invalid neighbors, closing notes and interruptions.
- Bind live transforms per assistant message. Check retries, reload and partial historical cards. Recover missing links and picker items without rewriting history.
- Test immediate expansion during session replay, double clicks across adjacent cards, resize, tool expansion, file deletion and identical clipped names. Show all rows in regular mode. Keep all entries available in the picker.
- Check all files, including folded ones, before sharing a folder link. Test long names alongside short ones.
- Suppress redundant labels at render time. Keep saved labels and link targets intact.
- Render only explicit deliveries. Skip routine edits and intermediates in the prompt. Accept scripts requested as deliverables. Never filter by extension.
- Preserve `pi-artifacts`. Ignore old `pi-changes` entries without modifying sessions. Never emit or render a change summary.
- Use only the current run's observations or a saved card for `new` and `modified`. Test creation, overwrites, missing evidence, contradictory labels and queued redelivery.
- Observe successful Pi edit and write calls through tool_execution_end. Test late vetoes, overlapping writes, reverts, redirects and shutdown.
- Bound snapshot reads. Keep no contents. Test missing evidence, file replacement, large files and Pi 1.10/1.11 path rules.
- Exercise queued follow-ups, duplicate installations and a later turn_end hook replacing drafts. Check one card per reply live and on replay.
- Only interactive Pi sessions get the instruction. Persist cards as custom entries and read actions from the current branch.
- Run `npm run typecheck -w pi-artifact-cards` and `npm test -w pi-artifact-cards`.
- From the root, run `npm run test:cards` with `tui-test` on PATH. Add `-- --cli <pi-js-entry>` for another Pi version. The suite uses an isolated HOME, an offline provider and a stub opener. Check single-package install, reload and command discovery.
- Check file and directory link targets, launcher failures, clipboard, narrow widths, replay, missing files and two independent sessions.
- Before merging, test the same commit on Linux and Windows with real terminals, non-ASCII paths and spaces.
- Check the npm tarball for all runtime modules and both guides with their screenshots. Test installation in an empty profile.
