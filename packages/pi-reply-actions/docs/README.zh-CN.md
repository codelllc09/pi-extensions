[English](../README.md) · **简体中文**

# pi-reply-actions

在 Pi 全屏终端里，点击回复下方的按钮即可复制、引用或创建分支。

![回复下方的 Copy、Reply 和 Fork 按钮。点击 Reply 后，追问前只插入一条短引用。](./images/reply.zh-CN.png)

使用 Pi 1.x（至少 1.10），在仓库根目录单次试用。

```bash
pi --tui-mode fullscreen -e ./packages/pi-reply-actions
```

仅当 Pi 加载了 [Plannotator](https://github.com/backnotprop/plannotator) 时才显示 **Annotate**。如需单次试用批注，在命令末尾加上 `-e npm:@plannotator/pi-extension@0.29.61`。

| 按钮 | 操作 |
|---|---|
| Copy | 用 `pi-copy-reply` 或 Pi 剪贴板复制 Markdown 原文。 |
| Reply | 在光标处插入 `[reply:12abcdef]` 这样的短引用。草稿里已有的编号不会重复插入。摘录原句可配合 `pi-quote-blocks`。 |
| Annotate | 在 Plannotator 中批注这条回复。意见回填草稿，可以继续编辑，手动发送。 |
| Fork | 任务或批注结束后，创建一个保留到这条回复的新会话。 |

操作栏随新回复保存，重开会话仍可用。启用前的旧回复保持原样。

Reply 会在模型上下文里给原回复标上对应编号。对话压缩后，`read_reply` 可按编号读取当前分支中用户引用过的回复，每次最多 1,200 个字符。使用工具白名单时请加入该工具。

## 在新标签页中 Fork

已保存的会话可选 **Open in a new … tab**，原对话和草稿都留在原标签。两个会话共用工作目录。选 **Use this tab** 会按 Pi 原生方式在当前标签切换，需先发送或清空草稿。

![加载 Plannotator 后显示 Annotate。点击 Fork 可选择在 Kitty 的新标签页或当前标签页打开分支。](./images/fork.zh-CN.png)

| 终端 | 新标签条件 |
|---|---|
| Linux Kitty | 当前窗口需允许执行 `kitten @ launch`。 |
| WezTerm | 通过 WezTerm CLI 在当前窗格所在窗口打开。 |
| Linux Ghostty | 需要 Ghostty GTK 1.4 及以上、单实例模式和 D-Bus。用 `ghostty -e` 启动会关闭单实例模式。 |
| Windows Terminal | `wt.exe -w 0` 选择最近使用的窗口。参数含 `;` 时只提供原地 Fork。 |

Alacritty、未识别的终端、SSH、tmux、screen 和 Zellij 保留原地确认。设置 `PI_REPLY_FORK=current` 可始终使用原地确认。

若新 Pi 未确认启动，原标签保持不变。可用 `/resume` 按提示中的会话 ID 找回已保存的分支。
