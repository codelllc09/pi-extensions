[English](../README.md) · **简体中文**

# pi-moderation-guard

当 provider 的内容审核或流中断打断任务时，让 Pi 的对话继续下去。

## 功能

- **敏感图片（默认启用）：** 识别 `input new_sensitive, messages[N]'s content[M] image is sensitive` 这类报错。在后续模型请求中把该图片替换为文字占位，把失败的 assistant 尝试从模型上下文中省略，显示包含原始 provider id 和模型名的持久提示，并自动继续对话。原始会话记录、界面中的对话、导出内容和本地图片保持不变，你仍可查看原图。
- **响应中断（可选备用模型）：** 当响应在 Pi 自身重试后仍以 provider 审核、拒答、断流、socket、超时或 429/5xx 错误结束（例如 `Stream ended without finish_reason`、`content_filter`、`sensitive`、`Anthropic stream ended before message_stop`）时，省略失败的尝试，把当前会话切换到下一个配置的备用模型（不改 thinking level），显示包含两边原始 provider/model id 的持久提示，并自动继续对话。
- **压缩摘要：** 配置了备用模型后，当前模型无法生成压缩摘要时，会按同一条备用模型链继续重试，并在使用备用模型时提示。
- 用户主动中断不会被当成审核失败。自动恢复按会话/链有次数上限。

## 备用模型（默认不启用）

默认不配置任何备用模型。不设置环境变量时，行为和只处理图片的版本完全一致：响应中断按原样停止。变量在需要时才读取，因此需在启动 Pi 前设置。

把 `PI_MODERATION_FALLBACK_MODELS` 设成用逗号分隔、按顺序排列的 `provider/modelId` 列表，id 使用 `/model` 中显示的原始值：

```bash
export PI_MODERATION_FALLBACK_MODELS="minimax-cn/DeepSeek-Flash,openrouter/z-ai/glm-5.4"
pi
```

PowerShell：

```powershell
$env:PI_MODERATION_FALLBACK_MODELS = "minimax-cn/DeepSeek-Flash,openrouter/z-ai/glm-5.4"
pi
```

- 模型 id 可以包含斜杠；`provider/modelId` 只在第一个 `/` 处分割。
- 找不到对应模型或没有配置凭据的条目不使用。
- 当前模型在列表里时，从它的下一项开始；否则从第一项开始；每次失败前进到下一项。
- 切换只影响当前会话并记录在会话历史中，不改默认设置，也不改 thinking level。
- 压缩摘要先尝试当前模型，失败后再按备用模型链尝试。

不绕过 provider 审核；只做审核/中断恢复，不改原始记录、界面和导出。

在仓库根目录运行 `pi --no-extensions -e ./packages/pi-moderation-guard` 可单独试用。
全局使用时，运行 `pi install ./packages/pi-moderation-guard`。
