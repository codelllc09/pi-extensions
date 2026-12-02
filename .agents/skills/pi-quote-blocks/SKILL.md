---
name: pi-quote-blocks
description: 仅当任务提到 pi-quote-blocks 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-quote-blocks — 插件专属须知

- 三层结构：卡片渲染在 editor 上方的 widget 区；草稿只存 `[Qn]` 标记；提交时 input transform 把标记展开成 Markdown 引用。
- 引用状态存 `globalThis[Symbol.for(...)]`，跨 `/reload` 保留；`pruneQuotes()` 在草稿为空时不得清理（提交时编辑器先清空，空草稿表示“正在提交”，不是用户删了标记）。
- 快捷键：Alt+Q / Alt+H / Alt+E，用 `PI_QUOTE_KEY_{QUOTE,FOLD,MANAGE}` 改（逗号分隔可绑多个）；`PI_QUOTE_CLIPBOARD=0` 关剪贴板回退；`PI_QUOTE_FOLD_LINES` 默认 8；`PI_QUOTE_ALLOW_UNREVIEWED=1` 跳过版本白名单。
- 版本：`MIN_PI_VERSION = "1.0.3"`，`REVIEWED_PI_VERSIONS = ["1.0.3", "1.4.0"]`；devDeps 钉 1.4.0。当前宿主 1.7.0 未列入：live selection 会被禁用并提示，只剩剪贴板回退；要恢复选区读取需先复核并加版本，或临时 `PI_QUOTE_ALLOW_UNREVIEWED=1`。
- `alt+shift+<键>` 在 pi-tui 1.4.0 与 1.7.0 都匹配不到任何编码（kitty CSI-u 会归一成 `alt+<键>`）；配置了这类键必须在 `session_start` 警告，不能静默失效。
- 选区读取是唯一的内部 API：用一次性的零行 `ctx.ui.setWidget` 桥接拿到 renderer（`getActiveSelectionText` / `clearTextSelection` / `requestRender` / `hasOverlay`），且必须全屏模式；其余走公开 API。
- 剪贴板回退（选区不可用时）：macOS `pbpaste`、Windows PowerShell `Get-Clipboard`、Linux `termux-clipboard-get` / `wl-paste` / `xclip` / `xsel`；依赖 Pi 全屏 copy-on-select（默认开）把系统剪贴板与选区同步。
- 验证：`npm run typecheck && npm test`（49 例）。
