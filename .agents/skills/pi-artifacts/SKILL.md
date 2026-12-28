---
name: pi-artifacts
description: Maintain and test explicit file delivery cards in packages/pi-artifacts.
---

- Keep the prompt, parser and assistant-only display transform in sync. Never infer outputs from ordinary paths, edits or tool logs.
- Test closing notes, fenced examples and picker recovery from completed replies without saved cards.
- Test per-entry mouse toggles across tool expansion and resize. Show all rows in regular mode. Keep all entries available in the picker.
- Check all files, including folded ones, before sharing a folder link. Test long names alongside short ones.
- Suppress redundant labels at render time. Keep saved labels and link targets intact.
- Only interactive Pi sessions get the instruction. Persist cards as custom entries and read actions from the current branch.
- Run `npm run typecheck -w pi-artifacts` and `npm test -w pi-artifacts`.
- In an isolated HOME, use an offline fixture provider and stub the OS opener. Check file and directory link targets, clipboard, narrow widths, replay, missing files and two independent sessions.
- Before merging, test the same commit on Linux and Windows with real terminals, non-ASCII paths and spaces.
