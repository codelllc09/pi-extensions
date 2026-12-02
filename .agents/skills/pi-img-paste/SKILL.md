---
name: pi-img-paste
description: 仅当任务提到 pi-img-paste 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-img-paste — 插件专属须知

- pi 原生 `Ctrl+V` 把剪贴板图片落到 `/tmp/pi-clipboard-<uuid>.<ext>`，只往编辑器插路径文本，不产生附件。
- paste 路径正则必须锚定 tmp 前缀：`(?<![\w/])`，否则 `/var/tmp/pi-clipboard-…` 会内嵌命中 `/tmp/…`；已包裹的 `[image: <path>]` 靠交替顺序优先整体匹配，不重复包裹。
- 只有 `ctx.model.input` 含 `image` 才把路径升级为附件；视觉能力以 models-store 的 `input` 声明为准，勿凭模型名判断。
- `input` 事件 transform 可同时改 text 与 images；`source === "extension"` 必须直接返回，防自触发环。
- 会话条目类型 `pi-img-paste-figure`；兼容读取 pi-look 的 `pi-look-figure`。
- 悬停缩略图、点击看图等 TUI 交互自动化测试覆盖不到；改动后人工贴图回归。
- 验证：`npm run typecheck && npm test`（16 例）；真机 `pi -e packages/pi-img-paste/img-paste.ts`，或安装后 `/reload`。
