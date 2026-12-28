**English** · [简体中文](./docs/README.zh-CN.md)

# pi-changes

Summarize files changed by successful local Pi `edit` and `write` calls at the end of an interactive run. No Git repository or model instructions required.

From the repository root:

```sh
pi -e ./packages/pi-changes
```

- Files delivered by `pi-artifacts` in the same run are excluded from the list and totals. An empty list hides the card.
- Each file appears once. Counts compare the original and final text when available. Restored text drops out.
- Use Pi’s tool output key to expand or collapse lists longer than three files. The card shows your configured key.
- A dash means a count is unavailable. The total also shows a dash if any count is missing.
- Shell commands and other tools are outside the summary. Aborted runs may have no card.

The extension reads bounded local snapshots in memory. Its session entry stores only paths and line counts.
