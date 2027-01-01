**English** · [简体中文](./docs/README.zh-CN.md)

# pi-tui-md-renderer

Read formatted replies, copy individual code blocks and preview local images in Pi.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="./docs/images/minimal-light.png">
  <img src="./docs/images/minimal.png" alt="A Pi reply with a heading, a quote, a Python block with a Copy button and a captioned line chart.">
</picture>

## Install

Requires Pi 1.10 or later in the 1.x series.

```sh
pi install npm:pi-tui-md-renderer
```

In an open Pi session, run `/reload`. To try the current checkout for one session without changing your settings, run

```sh
pi --tui-mode fullscreen -e ./packages/pi-tui-md-renderer
```

**Minimal** is the default preset. It follows Pi's light or dark theme. Assistant replies use six heading colors, muted quotes, underlined links and an 80-column reading width. Long code can use extra space.

- In fullscreen, click **⧉ Copy** on a completed fenced block, including one in a list, to copy its code without fences or display wrapping.
- Assistant replies also render GitHub alert blockquotes (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`), Obsidian callouts (such as `[!info]`, `[!success]`, `[!question]`, `[!danger]`, including custom titles, types and fold markers shown expanded), `==highlight==` and `[^footnotes]` with definitions. These display-only extensions leave messages unchanged.
- TUI sessions add one short system-prompt guideline so the model knows these formats are available and uses alert blocks for key takeaways, warnings and caveats.
- Put a local PNG or JPEG in its own paragraph, e.g. `![Example](./example.png)`. The caption uses the image title or, if absent, the alt text. Files must be within the working directory, at most 3 MiB and 12 megapixels. Unavailable images show text. Remote images are never fetched.
- In fullscreen on a terminal using the Kitty graphics protocol, click the image or its caption to open it in place. Zoom with the wheel or `+` / `-`, pan by dragging or using the arrow keys, and press `0` to fit. Press `Esc` or click outside the image to return.

Rendering respects Pi's image settings and leaves messages and model context unchanged.

![GitHub alerts, Obsidian callouts, inline highlight, a table, a Mermaid diagram and footnotes in a Pi reply](./docs/images/extensions.png)


[Chinese prompt](https://github.com/codelllc09/pi-extensions/blob/main/tests/markdown/prompt.md) · [English prompt](https://github.com/codelllc09/pi-extensions/blob/main/tests/markdown/prompt.en.md)

With `tui-test` on PATH, run `npm run test:markdown` from the repository root to replay both prompts offline with the same fixed reply.
