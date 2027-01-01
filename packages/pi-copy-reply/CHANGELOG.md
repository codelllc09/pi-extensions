# Changelog

History and migration notes. The npm package ships only the extension and
READMEs; this file lives in the repository.

## 0.4.3 (2026-12-25)

### Changed

- Fall back to Windows PowerShell `Set-Clipboard` when Pi's native clipboard
  helper is unavailable or fails, reading raw UTF-8 from stdin.
- Treat a clipboard writer that exits before consuming its input as a failure
  and try the next available tool.
- Report copy failures as "could not write to the clipboard" instead of
  assuming no clipboard tool exists.

### Internal

- Cover clipboard failure handling and Unicode copies through the Windows
  PowerShell path.

## 0.4.2 (2026-11-27)

### Changed

- Metadata only: `repository`, `homepage`, and `bugs` now point to the
  monorepo this package lives in; no code change

## 0.4.1 (2026-11-01)

### Internal

- Publishing migrated to OIDC trusted publishing (no npm token); no code change

## 0.4.0 (2026-10-31)

### Changed

- A reply is now the FINAL text message of a user turn, not every assistant
  message. Pi stores one assistant message per LLM call, so a single logical
  reply used to show up as several picker rows (progress notes the agent
  writes between tool calls). Mid-turn texts are still copyable via the
  built-in `/tree` + `Ctrl+X`

## 0.3.0 (2026-10-30)

### Added

- Two-pane picker overlay (`ctx.ui.custom`, docked bottom-center like Pi's
  native select): list pane plus a live multi-line preview of the highlighted
  reply — a reply's content is now visible before copying, not just a
  one-line label
- `v` full view: scrollable raw reply text (blank lines and indentation
  kept); grows the preview by the rows the collapsed list gives back, so the
  window height never jumps
- Mouse support (fullscreen mode): wheel moves the selection (scrolls in
  full view), click selects, double-click copies
- Keyboard: `PgUp`/`PgDn` move by 5; Esc in full view goes back to the list

### Fixed

- `/copy-reply N` now counts from the newest reply (N=1 newest), as both
  READMEs had always documented. Previously N counted from the oldest reply,
  silently copying a different message than documented. Picker row numbers,
  `N`, and `last` now agree everywhere

### Changed

- First-line peeks strip only leading Markdown markers and paired emphasis;
  hyphens inside words no longer disappear (`one-liner` stays `one-liner`)
- Plain `ctx.ui.select` fallback (Pi versions without `ctx.ui.custom`)
  resolves the picked reply by position instead of parsing the label text

### Internal

- License changed from 0BSD to MIT (request of the author)
- TypeScript typecheck, vitest suites (pure functions + a picker harness
  that drives the real component), CI workflow; publish workflow runs
  `npm ci` so `prepublishOnly` checks pass on the runner

## 0.2.1 (2026-10-29)

- Pack: move the Chinese README into `docs/` so `npm` ships both languages

## 0.2.0 (2026-10-28)

- Rename command `/copy` → `/copy-reply` (Pi 1.4 added a built-in `/copy`
  for the last message)

## 0.1.1 (2026-10-28)

- Initial published release: `/copy` picker, `last`, and `N`-th reply
