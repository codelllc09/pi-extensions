---
name: pi-copy-reply
description: 仅当任务提到 pi-copy-reply 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-copy-reply — 插件专属须知

- 入口：`/copy-reply`（picker）、`/copy-reply last`、`/copy-reply N`；序号三处一致：**1 = 最新**。
- `collectReplies` 必须 newest-first 且 `n = i + 1`。一个“回复”= 一个用户回合的最后一条非空 assistant 文本；工具结果/思考消息不切分回合。`tests/` 对此有断言。
- Picker 布局常量：`LIST_ROWS = 6`、`PREVIEW_ROWS = 9`、`FULL_ROWS = PREVIEW_ROWS + LIST_ROWS - 1`；全屏视图让列表塌成 1 行，窗口总高恒定。列表窗口以选中项为中心；render 缓存 key = `width:view:index:scroll`。
- 鼠标坐标是组件局部（`y = 0` 是第一渲染行）；单击选中、双击复制；滚轮正 delta 向下；仅全屏模式触发。
- 优先用 `getNativeClipboard().setText`。加载或写入失败时，Windows 用 `powershell.exe` 的 `Set-Clipboard`，其他平台依次用 `wl-copy`、`xsel`。回复只走 UTF-8 标准输入，不拼进命令或写入文件。
- 写入前监听子进程和 stdin 的错误。命令退出后仍可能收到 EPIPE。只在退出码为 0 且 stdin 已写完时判定成功。测试提前退出、后备工具接手和全部失败。
- 宿主事实（pi-tui 1.10.0 复核）：`tui.select.*` 只有 up / down / pageUp / pageDown / confirm / cancel；`wrapTextWithAnsi("")` → `[""]`，且保留前导缩进；`getNativeClipboard` 仍在 pi-tui 导出。
- `firstLine` 只剥行首 Markdown 标记与成对强调；`#1`（# 后无空格）不是标题，必须保留。
- 验证：`npm run typecheck && npm test && npm run check:arch`。Windows 用真实 PowerShell 管道回传合成长文本，执行前替换剪贴板写入，避免覆盖桌面内容。
- devDeps 的 pi 宿主钉 1.10.0；升级前按上面的宿主事实复核。
