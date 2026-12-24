---
name: pi-quote-blocks
description: 仅当任务提到 pi-quote-blocks 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-quote-blocks — 插件专属须知

- 三层结构：卡片渲染在 editor 上方的 widget 区；草稿只存 `[Qn]` 标记；提交时 input transform 把标记展开成 Markdown 引用。
- 同一 sessionManager 中收到同一个 `session_start` 事件的副本共用草稿、待发送块和预览缓存，避免命令、快捷键与提交使用不同副本时串用旧引用。渲染器按实例隔离。编辑和管理操作按引用对象核对身份，编号与原文相同也不能把迟到的操作套用到重建的引用。首份副本关闭时停用整份草稿，所有副本忽略迟到的剪贴板、编辑和选择结果。`/reload` 仅在会话 ID、最近用户消息 ID 和编辑器文本均未变时交接一次仍有标记的引用块，新增引用避开已有标记。`pruneQuotes()` 遇到**空草稿**不清块，而是把块移到 `pendingSubmit` 并立即清空卡片：提交时编辑器先清空、`input` 事件后到，这一手让卡片当场消失又不丢引用。`input` 处理器合并 `pendingSubmit` + 现有块做展开，无引用则丢弃；只要草稿重新出现非空文本就立刻作废暂存（用户自己在敲字，不是提交在途），所以用户手打 `[Qn]` 会原样发出、不会复活已删的引用。**不要**改成定时器或直接删（慢终端下 submit 晚到会把标记原样发出去）。草稿非空时删标记仍算真删。两条路径都有单测（`tests/extension.test.ts` 的 "empty draft: manual clear vs submit"）。
- 快捷键：Windows 引用用 Alt+R，其他平台用 Alt+Q；折叠 Alt+H，管理 Alt+E，用 `PI_QUOTE_KEY_{QUOTE,FOLD,MANAGE}` 改（逗号分隔可绑多个）；快捷键提示跳过后注册的操作和 Pi 保留键，升级时核对 `ExtensionRunner.getShortcuts`；`PI_QUOTE_CLIPBOARD=0` 关剪贴板回退；`PI_QUOTE_FOLD_LINES` 默认 8。
- 版本：`MIN_PI_VERSION = "1.0.3"` 以下跳过 live selection、只走剪贴板（扩展照常加载，`/quote` 等不受限）；`TESTED_PI_VERSIONS`（现为 1.0.3/1.4.0/1.7.0/1.8.0）**只是文档**，未列入的版本照常跑 live selection，不提示。兼容性靠每次按键的能力探测（`getRenderer`）+ 剪贴板回退，跟上游 pi-quote 0.1.3 一致；旧的硬版本门与 `PI_QUOTE_ALLOW_UNREVIEWED` 已删。
- 实测加版本的方法：`tui-test run --cols 140 --rows 40 --restart --env PI_QUOTE_CLIPBOARD=0 -- pi --agent-dir <临时目录> --no-extensions --extension <本包 quote-blocks.ts> --no-mcp --offline --no-tools --no-context-files --no-session`，`mouse drag` 选一段启动文案后 `key press <引用键>`：编辑器出现 `[Q1]`、编辑器上方出现 `❝ Q1 · …` 卡片，再按一次引用键 应提示「Select transcript text with mouse」（证明 `clearTextSelection`/`requestRender` 生效）。引用成功时会 `notify` 一行 `Quoted as block Qn (… · selection|clipboard|reply -N)`；pi 把 info 通知渲染成转录里的一条常驻状态行，这条会一直留到下一条状态替换它——**这是预期的确认行，不是泄漏**，不要为此改成 setStatus 或删掉。调试日志另有 `createBlock: … from <source>`。
- tmux 复现（issue #1 的环境）：配置文件只写 `set -g mouse on`，`tui-test run … -- tmux -L <sock> -f <该配置> new-session -s q "env -u DISPLAY -u WAYLAND_DISPLAY pi …"`，拖选 + 引用键 的通知必须是 `· selection`——无显示时 `wl-paste`/`xsel` 必失败，若走了剪贴板就引不出来。
- 引用提示取注册时的第一个有效绑定，包含 Linux 和 WSL 的自定义键。
- `alt+shift+<键>` 在 pi-tui 1.4.0–1.8.0 匹配不到任何编码（kitty CSI-u 会归一成 `alt+<键>`）；1.10.0 起 Kitty CSI-u（如 `\x1b[113;4u`）能匹配 `alt+shift+<键>`，legacy 序列仍不行。只对 1.10.0 之前的宿主在 `session_start` 警告（`deadAltShiftKeys(VERSION)`），不能静默失效。
- 选区读取是唯一的内部 API：用一次性的零行 `ctx.ui.setWidget` 桥接拿到 renderer（`getActiveSelectionText` / `clearTextSelection` / `requestRender` / `hasOverlay`），且必须全屏模式；其余走公开 API。
- 剪贴板回退（选区不可用时）：macOS `pbpaste`、Windows PowerShell `Get-Clipboard`、Linux `termux-clipboard-get` / `wl-paste` / `xclip` / `xsel`；依赖 Pi 全屏 copy-on-select（默认开）把系统剪贴板与选区同步。
- Windows PowerShell 读取剪贴板时向管道输出无 BOM 的 UTF-8。测试用合成文本替代剪贴板，保留 Linux 读写顺序和日志路径。
- 验证：`npm run typecheck && npm test`；Windows 另测真实 PowerShell 管道。devDeps 钉 1.10.0。
