**English** · [简体中文](./docs/README.zh-CN.md)

# pi-changes

Summarize files changed by successful local Pi `edit` and `write` calls at the end of an interactive run. No Git repository or model instructions required.

From the repository root:

```sh
pi -e ./packages/pi-changes
```

- Files delivered by `pi-artifacts` in the same run are excluded from the list and totals. An empty list hides the card.
- On replay, `pi-artifacts` can recover missed files. They drop out of the summary in the original session and working directory. Forks retain the saved summary.
- Each file appears once. Counts compare the original and final text when available. Restored text drops out.
- In fullscreen mode, click **▸ N more** or **▴ Show less** to toggle this card. Regular mode shows all files.
- A dash means a count is unavailable. The total also shows a dash if any count is missing.
- The card appears once after all follow-ups finish. Aborted runs have no card.
- Only the final tool status counts. Shell commands and other tools are outside the summary.

The extension reads bounded local snapshots in memory. Its session entry stores only paths and line counts.
