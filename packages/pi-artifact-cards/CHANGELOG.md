# Changelog

## Unreleased

- Recognize standalone `:artifact[label](path)` deliveries alongside the quoted form in live replies and session history. Ordinary Markdown links stay in the reply.

## 0.1.0 (2026-12-28)

- `pi-artifact-cards` replaces the local `pi-artifacts` and `pi-changes` packages. Keep one source in Pi and remove the old paths from launch commands.
- Show only files the model explicitly delivers. Keep verified NEW and MOD badges and omit change summaries and line counts.
- Restore existing Files cards and ignore old Changes entries without rewriting sessions.
