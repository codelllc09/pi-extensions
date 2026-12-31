---
name: pi-moderation-guard
description: 仅当任务提到 pi-moderation-guard 插件时读取（修改、排查、测试都算）；其他情况不要加载。
---

# pi-moderation-guard — 插件专属须知

- 两条恢复路径，都在 `agent_before_settle`（outcome = `error`）：
  1. 图片敏感错误（始终启用，不读环境变量）：`planRecovery` 生成三条 boundary draft：`context_edit` 替换图片所在消息 content（保留文本 + 占位文本，**不能删整条 toolResult**，否则 tool_use 配对断裂）；`context_edit` (`replacement: null`) 省略失败的 assistant error；`custom_message`（`display: true`）提示原始 provider/model id 与图片来源；返回 `continue: true`。
  2. 响应中断（仅当 `PI_MODERATION_FALLBACK_MODELS` 非空）：`isInterruptionError` 识别审核/断流/socket/超时/429/5xx 等最终错误（排除 abort）；`switchToFallback` 用 `ctx.modelRegistry.find` + `pi.setModel` 切到配置链中当前模型之后的第一个可用模型，`context_edit(null)` 省略失败尝试 + `custom_message` 提示，`continue: true`。**不改 thinking level，不关 thinking**。
- 配置默认不启用：`PI_MODERATION_FALLBACK_MODELS` 未设置/为空时必须完全静默返回 undefined（不得提示、不得切模型）。列表格式 `provider/modelId` 逗号分隔，模型 id 可含 `/`（只在第一个 `/` 分割），无对应模型/无凭据的条目跳过。
- `session_before_compact`：环境变量未设置直接返回；否则依次用当前模型、备用链调用从宿主导入的 `compact(preparation, model, apiKey, stringHeaders(auth.headers), customInstructions, signal, thinkingLevel, undefined, auth.env, undefined, undefined, sessionId)`；失败换下一个，成功返回 `{ compaction }`；备用模型生效时 `ctx.ui.notify` 提示。全部失败返回 undefined，交回 pi 默认路径报原错。
- 定位图片：`messages[N].content[M]` 按“展平后的 projected messages（含 system，每条 toolResult 单独算）”匹配；校验 content[M] 确实是 image；匹配不到时兜底取最新一张 projected image。pi 实际发给 Anthropic 的 payload 索引与 provider 内部编号不同（MiniMax 实测偏移，勿改回 payload 索引）。
- `context_edit` 只改模型上下文；原始 session/UI/导出/本地文件保持不变，用户仍能看到原图。提示文案英文在前、中文在后；provider/model 用原始 id，不写死映射。
- 恢复上限：`recoveries` 按 session id 计数，上限 `max(5, 备用链长度 + 1)`；非 error 结束、无法规划或 `session_shutdown` 时清状态。
- 宿主 API 复核：pi-coding-agent 1.10.0 已支持 `agent_before_settle`、`context_edit`、`custom_message`、`pi.setModel`、`session_before_compact`、`compact`；已在 1.12.0/1.10.0 运行时用 mock Anthropic API 端到端验证：敏感图片恢复、未配置环境变量时静默、断流后切换备用模型自动继续、compaction 主模型失败后备用模型成功。
- 验证：`npm run typecheck && npm test`。
