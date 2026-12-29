**English** · [简体中文](./docs/README.zh-CN.md)

# pi-reply-actions

Click an action below a completed reply in Pi's fullscreen terminal. Try it once from the repository root with Pi 1.10 or later.

```bash
pi -e ./packages/pi-reply-actions -e npm:@plannotator/pi-extension@0.29.61
```

Omit the second `-e` if you already have [Plannotator](https://github.com/backnotprop/plannotator) or don't need browser annotations.

| Button | Action |
|---|---|
| Copy | Copy the original Markdown with `pi-copy-reply` or Pi's clipboard. |
| Reply | Insert a short reference such as `[reply:12abcdef]` once per reply in the draft. Use `pi-quote-blocks` to quote a specific passage. |
| Annotate | Open this reply in Plannotator. Feedback returns to your draft for editing. You decide when to send. |
| Fork | Confirm a new session through this reply. Finish active work and send or clear any draft first. |

Pi saves the bar with each new answer. Reopening a session restores those bars. Earlier replies without a bar stay unchanged.

Reply labels the original answer in the model's context. If compaction hides it, the `read_reply` tool can retrieve a cited answer on this branch, up to 1,200 characters at a time. Include that tool if you use a tool allowlist.
