[English](../README.md) · **简体中文**

# pi-reply-actions

在 Pi 全屏终端里，直接点击最终回复下方的按钮。使用 Pi 1.10 或更高版本，在仓库根目录单次试用。

```bash
pi -e ./packages/pi-reply-actions -e npm:@plannotator/pi-extension@0.29.61
```

已装 [Plannotator](https://github.com/backnotprop/plannotator) 或不需要网页批注时，省略第二个 `-e` 及其参数。

| 按钮 | 操作 |
|---|---|
| Copy | 用 `pi-copy-reply` 或 Pi 剪贴板复制 Markdown 原文。 |
| Reply | 在光标处插入 `[reply:12abcdef]` 这样的短引用。草稿里已有的编号不会重复插入。摘录原句可配合 `pi-quote-blocks`。 |
| Annotate | 在 Plannotator 中批注这条回复。意见回填草稿，可以继续编辑，手动发送。 |
| Fork | 确认后创建一个保留到这条回复的新会话。请先结束当前任务，发送或清空草稿。 |

操作栏随新回复保存，重开会话仍可用。启用前的旧回复保持原样。

Reply 会在模型上下文里给原回复标上对应编号。对话压缩后，`read_reply` 可按编号读取当前分支中用户引用过的回复，每次最多 1,200 个字符。使用工具白名单时请加入该工具。
