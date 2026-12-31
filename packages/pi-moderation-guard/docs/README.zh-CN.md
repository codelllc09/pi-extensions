[English](../README.md) · **简体中文**

# pi-moderation-guard

当 provider 判定历史图片敏感而拒绝请求时，让 Pi 的对话继续下去。

- 识别类似 `input new_sensitive, messages[N]'s content[M] image is sensitive` 的 provider 报错。
- 在后续模型请求中把该图片替换为文字占位，把失败的 assistant 尝试从模型上下文中移除，显示持久提示（含原始 provider id 和模型名），并自动继续对话。
- 不改原始会话记录、界面中的对话、导出内容和本地图片文件——你仍可在会话中看到原图。
- 兜底：匹配不到 provider 的消息编号时，从最新的剩余图片开始尝试。连续恢复 5 次后停止，保留 Pi 原来的报错。
- 只处理图片审查类错误；其他错误不处理，也不绕过 provider 审核。

在仓库根目录运行 `pi --no-extensions -e ./packages/pi-moderation-guard` 可单独试用。
全局使用时，运行 `pi install ./packages/pi-moderation-guard`。
