# Changelog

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
