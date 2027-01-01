[English](../README.md) · **简体中文**

# pi-tui-md-renderer

在 Pi 里阅读排版后的回复、单独复制代码块、原位预览本地图片。

<picture>
  <source media="(prefers-color-scheme: light)" srcset="./images/minimal-light.zh-CN.png">
  <img src="./images/minimal.zh-CN.png" alt="Pi 回复中的标题、引用、带复制按钮的 Python 代码块和带图注的折线图。">
</picture>

## 安装

需要 Pi 1.x（至少 1.10）。

```sh
pi install npm:pi-tui-md-renderer
```

在已打开的 Pi 会话里运行 `/reload`。不写入设置、只用当前检出试用一次，可运行

```sh
pi --tui-mode fullscreen -e ./packages/pi-tui-md-renderer
```

预设 **Minimal** 跟随 Pi 明暗主题。助手回复使用六色标题、浅灰引用线和带下划线的链接。正文每行最多约 40 个汉字，长代码可利用额外宽度。

- 全屏模式下，回复完成后点代码块右上角的 **⧉ Copy**，列表内也可用。复制内容保留原有缩进，不含围栏和显示折行。
- 助手回复还支持 GitHub 告警块（`> [!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]`、`[!CAUTION]`）、Obsidian Callouts（如 `[!info]`、`[!success]`、`[!question]`、`[!danger]`，支持自定义标题、类型和折叠标记，折叠内容始终展开显示）、`==高亮==` 和 `[^脚注]` 及其定义。这些扩展只影响显示，不改会话原文。
- TUI 会话会注入一句简短的提示词，让模型知道这些格式可用，并在关键结论、警告和注意事项处使用告警块。
- 本地 PNG 或 JPEG 单独成段即可预览，如 `![示例](./example.png)`。图注优先用图片标题，未指定时用替代文字。图片须位于工作目录内，最大 3 MiB、1200 万像素。预览遵循 Pi 的终端图片设置，无法显示时保留文字，不下载远程图片。
- 终端支持 Kitty 图形协议时，在全屏模式下点图片或图注即可查看大图。滚轮或 `+` / `-` 缩放，拖动或方向键平移，`0` 适应窗口。按 `Esc` 或点图片外侧返回。

渲染不改变会话原文和模型上下文。

![Pi 回复中的 GitHub 告警块、Obsidian Callouts、行内高亮、表格、Mermaid 图和脚注](./images/extensions.zh-CN.png)


[中文测试题](https://github.com/codelllc09/pi-extensions/blob/main/tests/markdown/prompt.md) · [英文测试题](https://github.com/codelllc09/pi-extensions/blob/main/tests/markdown/prompt.en.md)

安装 `tui-test` 后，在仓库根目录运行 `npm run test:markdown`，用同一份固定回复离线回放两版提示词。
