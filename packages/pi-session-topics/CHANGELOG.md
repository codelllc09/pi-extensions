# Changelog

## 0.1.4 (2026-11-27)

### Changed

- Metadata only: `repository`, `homepage`, and `bugs` now point to the
  monorepo; no code change.

## 0.1.3 (2026-11-02)

### Added

- `/topic clear` and `PI_TOPIC_ROUNDS`.

### Changed

- Pick summary models from explicit `PI_TOPIC_SUMMARY_MODELS` candidates or
  the active session model; remove the cheap-tier heuristic.

## 0.1.2 (2026-10-31)

### Fixed

- Guard stale contexts across session replacement and narrow
  `before_agent_start` handling.

## 0.1.1 (2026-10-29)

### Changed

- Move the Chinese README under `docs/`.

## 0.1.0 (2026-10-28)

- Initial npm release: session topic and rolling Last-3 footer chips via
  `ctx.ui.setStatus()`, `/topic`, and bilingual READMEs.
