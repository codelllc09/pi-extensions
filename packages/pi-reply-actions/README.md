**English** · [简体中文](./docs/README.zh-CN.md)

# pi-reply-actions

In fullscreen Pi, copy an answer, refer to it in a draft or fork the conversation.

![Copy, Reply and Fork below a response. Reply inserts a short reference before the follow-up question.](./docs/images/reply.png)

Try it from the repository root with Pi 1.x (at least 1.10).

```bash
pi --tui-mode fullscreen -e ./packages/pi-reply-actions
```

**Annotate** appears only when Pi loads [Plannotator](https://github.com/backnotprop/plannotator). To try it for one session, append `-e npm:@plannotator/pi-extension@0.29.61` to the command.

| Button | Action |
|---|---|
| Copy | Copy the original Markdown with `pi-copy-reply` or Pi's clipboard. |
| Reply | Insert a short reference such as `[reply:12abcdef]` once per reply in the draft. Use `pi-quote-blocks` to quote a specific passage. |
| Annotate | Open this reply in Plannotator. Feedback returns to your draft for editing. You decide when to send. |
| Fork | Start a session through this reply after the current task or review ends. |

Pi saves the bar with each new answer. Reopening a session restores those bars. Earlier replies without a bar stay unchanged.

Reply labels the original answer in the model's context. If compaction hides it, the `read_reply` tool can retrieve a cited answer on this branch, up to 1,200 characters at a time. Include that tool if you use a tool allowlist.

## Fork in a new tab

For saved sessions, choose **Open in a new … tab** to keep the original conversation and draft open. Both sessions work in the same directory. **Use this tab** runs Pi's in-place fork and requires an empty draft.

![With Plannotator loaded, the bar includes Annotate. Fork offers a new Kitty tab or the current tab.](./docs/images/fork.png)

| Terminal | New tab |
|---|---|
| Kitty on Linux | Requires permission to run `kitten @ launch` in the source window. |
| WezTerm | Uses the current pane's window and the WezTerm CLI. |
| Ghostty on Linux | Requires GTK 1.4+, single-instance mode and D-Bus. Starting Ghostty with `-e` disables single-instance mode. |
| Windows Terminal | Uses `wt.exe -w 0` in the most recently used window. Arguments containing `;` disable this option. |

Alacritty, unrecognized terminals, SSH, tmux, screen and Zellij keep the in-place confirmation. Set `PI_REPLY_FORK=current` to always use it.

If the new Pi does not confirm startup, the original stays open. Use `/resume` to find the saved fork by its session ID.
