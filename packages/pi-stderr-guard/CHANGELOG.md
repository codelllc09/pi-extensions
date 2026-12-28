# Changelog

## 0.2.0 (2026-12-29)

### Changed

- Only annotate results with no command output: `structuredContent.output`
  is empty when present, otherwise the tool text is `(no output)` (or that
  text plus an exit-code line). Commands that print something are left alone;
  previously almost every redirected inspection emitted the note
- Require the redirect to be on the same shell segment as the read-only
  inspection command. A compound command that redirects elsewhere no longer
  triggers the note

## 0.1.0 (2026-11-28)

### Added

- Initial release. Appends a one-line note to `bash` tool results when a
  read-only inspection command (`ls`, `stat`, `test`, `find`, `grep`, `rg`,
  read-only `git` subcommands, ...) discards stderr with `2>/dev/null` or
  `2>&-`, so an empty output is not mistaken for "absent". `PI_STDERR_GUARD=off`
  disables it.
