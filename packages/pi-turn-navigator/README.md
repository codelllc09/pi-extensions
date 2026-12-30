**English** · [简体中文](docs/README.zh-CN.md)

# pi-turn-navigator

Find an earlier question in fullscreen Pi without leaving your draft.

![The navigator on the left previews turn 7 of 22](docs/images/turns.png)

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

The strip defaults to the **left** with a two-column gap before the text. Pi keeps its own scrollbar setting. Set `PI_TURN_NAVIGATOR_SIDE=right` before starting Pi to switch sides. Set it to `left` or unset it to switch back.

The strip needs two prompts and six transcript rows. It uses seven columns on the left or five on the right and hides when fewer than 48 columns would remain for the transcript. In terminals without mouse motion reporting, click directly or use the wheel to preview.
