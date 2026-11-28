# Changelog

## 0.1.0 (2026-11-28)

### Added

- Initial release. Appends a one-line note to `bash` tool results when a
  read-only inspection command (`ls`, `stat`, `test`, `find`, `grep`, `rg`,
  read-only `git` subcommands, ...) discards stderr with `2>/dev/null` or
  `2>&-`, so an empty output is not mistaken for "absent". `PI_STDERR_GUARD=off`
  disables it.
