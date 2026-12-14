# Changelog

## 0.2.0 (2026-12-15)

### Added

- Draft figures show bordered Kitty thumbnails above the editor, packed by
  actual image columns, with hover preview and click-to-view.
- Session figure entries store `{ path, number }`; draft entries add
  `draft: true`. Legacy path strings and pi-look entries still replay.

### Changed

- Figure numbers are pinned on submit/send; unsent figures deleted from the
  draft release their numbers for reuse.
- Editor wrapping waits for other `session_start` handlers, and draft text is
  read from the active editor so other editor-replacing extensions coexist.

## 0.1.0 (2026-11-26)

### Added

- Image paste, split out of pi-look 0.3.0: `[figN]` labels in the editor,
  figure chips and thumbnails on sent messages, an in-terminal viewer, and
  automatic attachments for vision models.

### Changed

- No config file. Turn the package off in `pi config` instead of setting
  `"paste": false` in `pi-look.json`.
- Figure entries are written as `pi-img-paste-figure`. Entries written by
  pi-look are still read, so older sessions keep their labels.
