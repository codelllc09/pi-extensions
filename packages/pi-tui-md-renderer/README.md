# pi-tui-md-renderer

[简体中文](docs/README.zh-CN.md)

Try it from the repository root for one Pi session.

```sh
pi --tui-mode fullscreen -e ./packages/pi-tui-md-renderer
```

**Minimal** is the default preset. It follows Pi's light or dark theme. Assistant replies use six heading colors, muted quotes, underlined links and an 80-column reading width. Long code can use extra space.

- In fullscreen, click **⧉ Copy** on a completed fenced block, including one in a list, to copy its code without fences or display wrapping.
- Put a local PNG or JPEG in its own paragraph, e.g. `![Example](./example.png)`. Previews use Pi's image support and terminal settings. Files must be within the working directory, at most 3 MiB and 12 megapixels. Unavailable images show text. Remote images are never fetched.

Rendering leaves messages and model context unchanged.
