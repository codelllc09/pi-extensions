---
name: pi-moderation-guard
description: 仅当任务提到 pi-moderation-guard 插件时读取（修改、排查、测试都算）；其他情况不要加载。
---

# pi-moderation-guard — 插件专属须知

- 只处理 provider 图片审查错误：错误文本含 `messages[N]'s content[M] image is sensitive`；其他错误原样放行。
- 主流程在 `agent_before_settle`（outcome = `error`）：`planRecovery` 生成三条 boundary draft：
  1. `context_edit` 替换图片所在消息 content（保留文本 + 占位文本，**不能删整条 toolResult**，否则 tool_use 配对断裂）；
  2. `context_edit` (`replacement: null`) 省略失败的 assistant error 消息；
  3. `custom_message`（`display: true`）持久提示，含原始 provider id、model id、图片来源。
  返回 `{ entries: [...event.entries, ...edits], continue: true }`，pi 会自动 `agent.continue()`。
- 定位：`messages[N].content[M]` 按“展平后的 projected messages（含 system，每条 toolResult 单独算）”匹配；校验 content[M] 确实是 image；匹配不到时兜底取最新一张 projected image。pi 实际发给 Anthropic 的 payload 索引与 provider 内部编号不同（MiniMax 实测偏移，勿改回 payload 索引）。
- `context_edit` 只改模型上下文；原始 session/UI/导出/本地文件保持不变，用户仍能看到原图。提示文案英文在前、中文在后；provider/model 用原始 id，不写死映射。
- 连续恢复上限 5 次（按 session id 计数）；非 error 结束、无法规划或 `session_shutdown` 时清状态。
- 宿主 API 复核：pi-coding-agent 1.10.0 已支持 `agent_before_settle`、`context_edit`、`custom_message`；已在 1.12.0 运行时用 mock Anthropic 400 端点端到端验证（单图/双图链、auto-continue、原始记录保留）。
- 验证：`npm run typecheck && npm test`。
