[English](../README.md) · **简体中文**

# pi-artifact-cards

直接从 Pi 回复中打开本轮交付的文件。用 `/artifacts` 可以找回之前的文件、打开所在文件夹或复制路径。

卡片只汇总插件在本轮观察到的改动。要详细追踪变更，请用 **Git** 的 `git status` 查看工作区状态、`git diff` 查看逐行差异、`git log` 查阅提交历史。

## 从 npm 安装

适用于 Pi 1.x 的交互模式，最低版本为 1.10.0。以下 npm 命令将在首次发布后可用。

```sh
pi install npm:pi-artifact-cards
```

在已打开的 Pi 会话里运行 `/reload`。

只想试用一次且不写入设置，可运行以下命令。

```sh
pi -e npm:pi-artifact-cards
```

## 试一试

> Prepare a launch kit for Atlas with a landing page, announcement, checklist, schedule and app icon. Update the signup code and tests, too.

![Pi 列出五份交付文件和三个改动过的源文件](./images/overview.png)

**Files** 列出五份交付文件。**Changes** 的 **+9 −1** 只统计另外三个源文件。如果所有改动都在交付文件里，就只显示 **Files**。

全屏模式下，点击 **▸ 2 more** 展开卡片，点击 **▴ Show less** 收起。普通模式显示全部行。

![展开的文件卡片显示文件链接、说明、大小和共同目录](./images/expanded.png)

## 打开文件

点击文件名打开文件，点击目录打开所在文件夹。终端不支持本地链接时，可使用 `/artifacts`。

列表按回复从新到旧展示当前会话分支的交付文件。只有一个文件时直接进入操作菜单。**Copy path** 复制绝对路径。

| 1. 选择文件 | 2. 选择操作 |
| --- | --- |
| ![在文件列表中选中 preview.html](./images/picker.png) | ![打开文件、打开所在文件夹或复制路径](./images/actions.png) |

## 看懂卡片

- **NEW** 表示 Pi 新建了文件，**MOD** 表示 Pi 修改了已有文件。内容未变或无法确认操作时留空。窗口过窄时可能隐藏状态列。
- **Changes** 在排队追问结束后汇总本地成功的 `write` 和 `edit` 操作。Shell 命令、删除文件、中断的任务和已恢复原文的文件不计入。无法统计的行数或总数显示为 **—**。
- **Unavailable** 表示 Pi 找不到或无法访问文件。窗口极窄时显示 **!**。展开或收起卡片会刷新文件大小和可用性。

卡片在 Git 仓库外也能使用。切换分支后，已保存的统计保持不变，链接打开该路径下当前的文件。大文件或并发写入可能影响统计结果。

## 卡片里少了文件怎么办

请 Pi 把它列为交付物。插件会提示模型为每个文件单独写一行标记，例如 `:artifact[Landing page]{path="~/project/launch/preview.html"}`。普通路径、Markdown 链接和代码示例保留在正文中。

重开会话时，Pi 会恢复已保存的状态标签。如果回复有文件标记却没有保存卡片，仍可使用正文中的链接或 `/artifacts`。原回复保持不变。
