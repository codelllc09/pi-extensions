**English** · [简体中文](./docs/README.zh-CN.md)

# pi-changes

Summarize files changed by successful local Pi `edit` and `write` calls at the end of an interactive run. No Git repository or model instructions required.

From the repository root:

```sh
pi -e ./packages/pi-changes
```

- **NEW** means a path was absent before a successful write. **MOD** means an existing file changed. An unchanged or unverified file has no badge. Narrow windows may hide the column.
- With `pi-artifacts`, a delivered file shows its badge on the Files card. A queued follow-up starts fresh for that file.
- Files delivered by `pi-artifacts` in the same run are excluded from the list and totals. An empty list hides the card.
- Reopening the original session in its working directory hides all files shown in the adjacent Files card, including recovered entries. Forks retain the saved summary.
- Each file appears once. Counts compare the original and final text when available. Restored text drops out.
- In fullscreen mode, click **▸ N more** or **▴ Show less** to toggle this card. Regular mode shows all files.
- A dash means a count is unavailable. The total also shows a dash if any count is missing.
- The card appears once after all follow-ups finish. Aborted runs have no card.
- Only the final tool status counts. Shell commands and other tools are outside the summary.

The extension compares bounded snapshots per path. Concurrent writes by other processes between observations can affect the result. Session entries store only paths, statuses and line counts.
