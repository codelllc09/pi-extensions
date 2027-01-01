[English](../README.md) · **简体中文**

# pi-clean-view

实时显示工具调用、进度和模型返回的思考内容，完成后收在回答上方。

![完成的工作收起在回答上方](./images/folded.png)

- 全屏模式点击 **▸ Completed in 10s** 展开这一轮，点击 **▾** 或文字收起。
- 两种终端模式都能按 **F2** 切换全部。用 `PI_CLEAN_VIEW_KEY` 改键（如 `f6`），设为空字符串可禁用。下次工作时自动收起历史。
- 耗时从首次模型请求算到最后一次回复结束，包含工具执行时间。有 CC 记录的耗时就优先使用。纯文本回答不加折叠行。
- 失败的工具也能收起。保留 Pi 警告、中断提示和模型报错。即使已开启 `hideThinkingBlock`，工作时也显示思考内容。

在仓库根目录运行 `pi --no-extensions -e ./packages/pi-clean-view` 可单独试用。
全局使用时，运行 `pi install ./packages/pi-clean-view`。

不改会话记录、模型上下文或设置。
