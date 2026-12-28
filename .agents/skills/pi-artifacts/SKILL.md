---
name: pi-artifacts
description: Maintain and test explicit file delivery cards in packages/pi-artifacts.
---

- Keep the prompt, parser and assistant-only display transform in sync. Never infer outputs from ordinary paths, edits or tool logs.
- Interleave ten deliveries with prose, lists, tables and code examples. Check every streamed prefix, invalid neighbors, closing notes and interruptions.
- Bind live transforms per assistant message. Check retries, reload and partial historical cards. Recover missing links and picker items without rewriting history.
- Test immediate expansion during session replay, double clicks across adjacent cards, resize, tool expansion, file deletion and identical clipped names. Show all rows in regular mode. Keep all entries available in the picker.
- Check all files, including folded ones, before sharing a folder link. Test long names alongside short ones.
- Suppress redundant labels at render time. Keep saved labels and link targets intact.
- Accept only `new` and `modified` from the same session's synchronous `pi-changes:status` reply or saved card. Test missing and contradictory labels, replay without the observer, and unknown status.
- Exercise queued follow-ups, duplicate installations and a later turn_end hook replacing drafts. Check one card per reply live and on replay.
- Only interactive Pi sessions get the instruction. Persist cards as custom entries and read actions from the current branch.
- Run `npm run typecheck -w pi-artifacts` and `npm test -w pi-artifacts`.
- From the root, run `npm run test:cards` with `tui-test` on PATH. Add `-- --cli <pi-js-entry>` for another Pi version. The suite uses an isolated HOME, an offline provider and a stub opener.
- Check file and directory link targets, launcher failures, clipboard, narrow widths, replay, missing files and two independent sessions.
- Before merging, test the same commit on Linux and Windows with real terminals, non-ASCII paths and spaces.
