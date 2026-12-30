[English](../README.md) · **简体中文**

# pi-turn-navigator

在全屏 Pi 中回看之前的提问，草稿留在原处。

![右侧刻度条预览 22 轮对话中的第 7 轮](images/turns.zh-CN.png)

## 试用

在仓库根目录运行，插件只在本次会话中加载。

```sh
pi --tui-mode fullscreen -e ./packages/pi-turn-navigator
```

如需持续使用，运行 `pi install ./packages/pi-turn-navigator` 后重启 Pi。

## 导航

- 只有当前阅读位置显示紫色长刻度。悬停预览提问、可用的本地时间和回答开头。
- 多轮对话共用一格时，在刻度条上滚动鼠标，逐轮选择。跳转后，长刻度会记住选中的那一轮。
- 点击跳转。最末刻度回到底部并跟随新输出。移开鼠标即可收起预览。

刻度条占 5 列，默认靠**右**。启动前设置 `PI_TURN_NAVIGATOR_SIDE=left` 可移到左侧，设为 `right` 或取消变量即可恢复。

当前正文至少有两次提问、终端宽度至少 53 列且正文高度至少 6 行时显示。终端不报告悬停时，可直接点击或用滚轮预览。
