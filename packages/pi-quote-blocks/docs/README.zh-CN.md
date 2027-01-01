[English](../README.md) · **简体中文**

# pi-quote-blocks

选中回复里的任意一段话，变成「引用块」再针对它回复 —— Codex 式的引用体验，纯终端实现。

```
❝ Q1 · 3 lines
│ The cache should expire after 24 hours.
│ … +1 more
❝ Q2 · 1 line
│ 改用 docker compose 部署
──────────────────────────────────────────────
❯ [Q1] 这个设计对吗？[Q2] 那这个呢
```

![输入框上方的引用卡片与草稿标记](./images/cards.png)

## 安装

```bash
pi install npm:pi-quote-blocks
```

或从源码安装，在本仓库克隆目录下执行：`pi install ./packages/pi-quote-blocks`

## 用法

Windows 默认用 `Alt+R` 引用，其他平台用 `Alt+Q`。若 WSL 中 Pi 占用 `Alt+Q` 取回排队消息，可设 `PI_QUOTE_KEY_QUOTE=alt+r`。

| 操作 | 效果 |
|---|---|
| 在对话区选中文字后按引用键 | 建立引用块，在光标处插入 `[Qn]` |
| 无选区时按引用键 | 引用剪贴板内容（Pi 默认会复制选区） |
| `/quote [n]` | 引用倒数第 n 条回复（默认最后一条） |
| `Alt+E` | 块管理器——停靠窗口、实时预览；`e` 编辑 · `r` 删除 · `i` 重插 marker · Enter 更多 |
| `Alt+H` | 折叠 / 展开卡片 |
| 发送 | 标记展开为 `> 引用`，未引用的块清除 |

`/quotes` 打开同一管理器（子命令：`clear` `fold` `unfold` `edit Qn`
`remove Qn` `preview`）。编写时卡片显示在输入框上方；删掉草稿里的
`[Qn]` 标记，对应卡片即消失。编号每批从 Q1 重新开始。

## 配置

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `PI_QUOTE_KEY_QUOTE` | Windows 用 `alt+r`，其他平台用 `alt+q` | 引用 |
| `PI_QUOTE_KEY_FOLD` | `alt+h` | 折叠或展开卡片 |
| `PI_QUOTE_KEY_MANAGE` | `alt+e` | 打开引用块管理器 |
| `PI_QUOTE_FOLD_LINES` | `8` | 卡片总行数超过即自动折叠 |
| `PI_QUOTE_CLIPBOARD` | 开 | `=0` 关闭剪贴板回退 |
| `PI_QUOTE_DEBUG` / `PI_QUOTE_DEBUG_LOG` | 关 / `quote-blocks-debug.log`（Windows 临时目录，其他平台为 `/tmp`） | 调试日志 |

非空的键位设置优先于默认值。使用 Pi 的按键名称，多个键用逗号分隔。提示跳过 Pi 保留键和被后续操作占用的键（依次注册引用、折叠、管理）。
pi-tui 1.10.0 起可通过 Kitty 键盘协议匹配 `alt+shift+<字母>`。更早版本会在启动时警告。

## 工作方式

终端输入框是纯文本网格，做不了行内浮动块，因此分三层：

1. **卡片**渲染在输入框上方的 widget 区
2. 正文只放 `[Qn]` 短标记——位置即引用锚点
3. **发送时**由 input 事件 transform 把标记展开为 Markdown 引用
   （`> …`），前后补空行避免惰性延续吞掉批注

各会话的引用和选区相互独立。同一编辑器中的多份插件共用一份草稿。即使移除副本或调整加载顺序，`/reload` 也只在草稿和最近一条用户消息均未变时恢复仍有标记的引用。新引用会跳过已有标记。第一份副本关闭时，所有副本都会取消待处理的编辑和剪贴板读取。即使标记和原文相同，旧编辑器或管理器也无法改动重建的引用。

## 兼容性

实时选区读取用的是渲染器内部 API（`getActiveSelectionText`、
`clearTextSelection`、`requestRender`、`hasOverlay`）。每次按引用键时先探测再调用。
非全屏、对话框打开或调用失败时回退到剪贴板（`pbpaste` / `xclip` / `xsel` / `wl-paste` /
`termux-clipboard-get` / `Get-Clipboard`）。`TESTED_PI_VERSIONS`（**1.0.3**、
**1.4.0**、**1.7.0**、**1.8.0**）只记录实测版本。更新的 Pi 使用同一套探测。

## 开发

```bash
npm install && npm run typecheck && npm test
```

## 致谢

「全屏选区获取」（widget-bridge 技巧与 API 探测）改自
[alandarev/pi-quote](https://github.com/alandarev/pi-quote) v0.1.2（MIT）；
块架构、标记展开、折叠为本仓库实现。详见 `LICENSE`。
