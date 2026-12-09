---
name: pi-quote-blocks
description: 仅当任务提到 pi-quote-blocks 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-quote-blocks — 插件专属须知

- 三层结构：卡片渲染在 editor 上方的 widget 区；草稿只存 `[Qn]` 标记；提交时 input transform 把标记展开成 Markdown 引用。
- 引用状态存 `globalThis[Symbol.for(...)]`，跨 `/reload` 保留；`pruneQuotes()` 在草稿为空时不得清理（提交时编辑器先清空，空草稿表示“正在提交”，不是用户删了标记）。
- 快捷键：Alt+Q / Alt+H / Alt+E，用 `PI_QUOTE_KEY_{QUOTE,FOLD,MANAGE}` 改（逗号分隔可绑多个）；`PI_QUOTE_CLIPBOARD=0` 关剪贴板回退；`PI_QUOTE_FOLD_LINES` 默认 8。
- 版本：`MIN_PI_VERSION = "1.0.3"` 以下拒绝；`TESTED_PI_VERSIONS`（现为 1.0.3/1.4.0/1.7.0/1.8.0）**只是文档**，未列入的版本照常跑 live selection，不提示。兼容性靠每次按键的能力探测（`getRenderer`）+ 剪贴板回退，跟上游 pi-quote 0.1.3 一致；旧的硬版本门与 `PI_QUOTE_ALLOW_UNREVIEWED` 已删。
- 实测加版本的方法：`tui-test run --cols 140 --rows 40 --restart --env PI_QUOTE_CLIPBOARD=0 -- pi --agent-dir <临时目录> --no-extensions --extension <本包 quote-blocks.ts> --no-mcp --offline --no-tools --no-context-files --no-session`，`mouse drag` 选一段启动文案后 `key press alt+q`：提示必须是「Quoted as block Q1 (… · selection)」而不是 clipboard，编辑器出现 `[Q1]`，再按一次 Alt+Q 应提示「Select transcript text with mouse」（证明 `clearTextSelection`/`requestRender` 生效）。
- `alt+shift+<键>` 在 pi-tui 1.4.0–1.8.0 都匹配不到任何编码（kitty CSI-u 会归一成 `alt+<键>`）；配置了这类键必须在 `session_start` 警告，不能静默失效。
- 选区读取是唯一的内部 API：用一次性的零行 `ctx.ui.setWidget` 桥接拿到 renderer（`getActiveSelectionText` / `clearTextSelection` / `requestRender` / `hasOverlay`），且必须全屏模式；其余走公开 API。
- 剪贴板回退（选区不可用时）：macOS `pbpaste`、Windows PowerShell `Get-Clipboard`、Linux `termux-clipboard-get` / `wl-paste` / `xclip` / `xsel`；依赖 Pi 全屏 copy-on-select（默认开）把系统剪贴板与选区同步。
- 验证：`npm run typecheck && npm test`（52 例）。devDeps 钉 1.8.0。
