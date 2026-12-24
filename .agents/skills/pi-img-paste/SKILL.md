---
name: pi-img-paste
description: 仅当任务提到 pi-img-paste 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-img-paste — 插件专属须知

- pi 原生 `Ctrl+V` 把剪贴板图片落到 `os.tmpdir()` 下的 `pi-clipboard-<uuid>.<ext>`（Linux 即 `/tmp/…`），只往编辑器插路径文本，不产生附件。
- paste 路径正则必须锚定 tmp 前缀：`(?<![\w/\\])`，且尾部用 `(?![\w/\\]|\.\w)` 截断，否则 `/var/tmp/pi-clipboard-…` 或 Windows 反斜杠路径会内嵌命中/截断；已包裹的 `[image: <path>]` 靠交替顺序优先整体匹配，不重复包裹。
- 只有 `ctx.model.input` 含 `image` 才把路径升级为附件；视觉能力以 models-store 的 `input` 声明为准，勿凭模型名判断。
- `input` 事件 transform 可同时改 text 与 images；`source === "extension"` 必须直接返回，防自触发环。
- 会话条目类型 `pi-img-paste-figure`；新条目数据 `{path, number}`，草稿条目另带 `draft: true`（回放不 pin，后写条目可顶替未 pin 的同号草稿）；旧字符串路径条目与 pi-look 的 `pi-look-figure` 按顺序兼容读取。
- 编号在 `onSubmit` / `addToHistory`（Alt+Enter 入队）/ 交互提交（`input`）时固定并落盘，`message_start` 兜底；草稿里删除的未发送图片在下一次粘贴时释放，新图领取最小空号。
- 输入框上方缩略图条用 `ctx.ui.setWidget(..., { placement: "aboveEditor" })`，只在全屏 Kitty 下绘制；多张图同一行靠 `\x1b[<col>G` 拼 Kitty placement（`HStack` 丢弃第二张图），按实际 `c=` 列宽排布并带三行边框。
- 输入框上方缩略图条的挂载、多张横排、`\x1b[<col>G` 定位、三行边框与窄窗换行有单测（`tests/extension.test.ts` 的 "draft thumbnails above the editor"）；悬停缩略图预览与点击放大自动化测试覆盖不到，改动后需人工贴图回归多张横排、删除标签、悬停预览与点击放大。
- 验证：`npm run typecheck && npm test`（27 例）；真机 `pi -e packages/pi-img-paste/img-paste.ts`，或安装后 `/reload`。
