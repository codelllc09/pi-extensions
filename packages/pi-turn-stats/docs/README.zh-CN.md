[English](../README.md) · **简体中文**

# pi-turn-stats

工作时在 Pi 的 Working 行实时显示本轮耗时，每个完成的回复下方空一行，以斜体引用显示统计，历史回复同样显示。

> *2 tools · **1 failed** · 2.1k tokens · done 12/29 1:07 AM*

![完成的回复及其单轮统计引用](./images/stats.png)

运行时 Working 行按秒计时，并拆分为思考与工具耗时，例如 `Working for 20s ( 3s ·  17s)`。思考时间是不含工具执行的其余时间；工具时间是任一工具运行中的墙钟时间，并行工具只算一次。图标需要 Nerd Font。回复下方的引用显示本轮工具调用总数、失败数、各次模型请求报告的 token 总量和本地完成时间。窄屏优先保留失败数。对应的 CC 摘要不重复显示。

在仓库根目录运行 `pi --no-extensions -e ./packages/pi-turn-stats` 可单独试用。
全局使用时，运行 `pi install ./packages/pi-turn-stats`。

可独立使用或搭配 [pi-clean-view](../../pi-clean-view/docs/README.zh-CN.md)。不改会话记录、模型上下文或设置。
