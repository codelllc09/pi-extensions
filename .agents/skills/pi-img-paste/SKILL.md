---
name: pi-img-paste
description: 仅当任务提到 pi-img-paste 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-img-paste — 插件专属须知

- pi 原生 `Ctrl+V` 把剪贴板图片落到 `/tmp/pi-clipboard-<uuid>.<ext>`，只往编辑器插路径文本，不产生附件。
- paste 路径正则必须锚定 tmp 前缀：`(?<![\w/])`，否则 `/var/tmp/pi-clipboard-…` 会内嵌命中 `/tmp/…`；已包裹的 `[image: <path>]` 靠交替顺序优先整体匹配，不重复包裹。
- 只有 `ctx.model.input` 含 `image` 才把路径升级为附件；视觉能力以 models-store 的 `input` 声明为准，勿凭模型名判断。
- `input` 事件 transform 可同时改 text 与 images；`source === "extension"` 必须直接返回，防自触发环。
- 会话条目类型 `pi-img-paste-figure`；新条目数据 `{path, number}`，草稿条目另带 `draft: true`（回放不 pin，后写条目可顶替未 pin 的同号草稿）；旧字符串路径条目与 pi-look 的 `pi-look-figure` 按顺序兼容读取。
- 编号在 `onSubmit` / `addToHistory`（Alt+Enter 入队）/ 交互提交（`input`）时固定并落盘，`message_start` 兜底；草稿里删除的未发送图片在下一次粘贴时释放，新图领取最小空号。
- 输入框上方缩略图条用 `ctx.ui.setWidget(..., { placement: "aboveEditor" })`，只在全屏 Kitty 下绘制；多张图同一行靠 `\x1b[<col>G` 拼 Kitty placement（`HStack` 丢弃第二张图），按实际 `c=` 列宽排布并带三行边框。
- 悬停缩略图、点击看图、输入框上方缩略图条等 TUI 交互自动化测试覆盖不到；改动后人工贴图回归多张横排、删除标签、窄窗口换行、缩略图悬停预览与点击放大。
- 验证：`npm run typecheck && npm test`（27 例）；真机 `pi -e packages/pi-img-paste/img-paste.ts`，或安装后 `/reload`。
