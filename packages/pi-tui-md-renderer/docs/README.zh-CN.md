# pi-tui-md-renderer

[English](../README.md)

在仓库根目录试用，仅对本次 Pi 会话生效。

```sh
pi --tui-mode fullscreen -e ./packages/pi-tui-md-renderer
```

预设 **Minimal** 跟随 Pi 明暗主题。助手回复使用六色标题、浅灰引用线和带下划线的链接。正文每行最多约 40 个汉字，长代码可利用额外宽度。

- 全屏模式下，回复完成后点代码块右上角的 **⧉ Copy**，列表内也可用。复制内容保留原有缩进，不含围栏和显示折行。
- 本地 PNG 或 JPEG 单独成段即可预览，如 `![示例](./example.png)`。图片须位于工作目录内，最大 3 MiB、1200 万像素。预览遵循 Pi 的终端图片设置，无法显示时保留文字，不下载远程图片。

渲染不改变会话原文和模型上下文。
