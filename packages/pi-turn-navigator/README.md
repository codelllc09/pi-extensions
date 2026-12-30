**English** · [简体中文](docs/README.zh-CN.md)

# pi-turn-navigator

Find an earlier question in fullscreen Pi without leaving your draft.

![The optional left layout previews turn 7 of 22](docs/images/turns.png)

## Try it

From the repository root, load the extension for one session.

```sh
pi --tui-mode fullscreen -e ./packages/pi-turn-navigator
```

For future sessions, run `pi install ./packages/pi-turn-navigator` and restart Pi.

## Navigate

- Only the current turn has a long purple tick. Hover to preview the prompt, local time when available, and the start of the reply.
- Several turns can share a tick. Use the wheel over the strip to step through them. After a jump, the long tick remembers the exact turn.
- Click to jump. The last tick returns to the end and follows new output. Move away to dismiss the preview.

The strip defaults to the **right**. Pi keeps its own scrollbar setting. For the left layout shown above, set `PI_TURN_NAVIGATOR_SIDE=left` before starting Pi. Set it to `right` or unset it to switch back.

The strip reserves five columns on the right or seven on the left from the start. Text stays in place when ticks appear after two prompts with at least six transcript rows. If the transcript would have fewer than 48 columns, the strip gives it the full width.

In terminals without mouse motion reporting, click directly or use the wheel to preview.
