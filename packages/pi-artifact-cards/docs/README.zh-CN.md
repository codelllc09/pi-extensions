[English](../README.md) · **简体中文**

# pi-artifact-cards

点击 Pi 回复末尾的文件名，直接打开本轮交付的文件。用 `/artifacts` 可以找回之前的交付物。

![五份交付文件及其链接、说明、大小和共同目录](./images/expanded.png)

## 从 npm 安装

适用于 Pi 1.x 的交互模式，最低版本为 1.10.0。

```sh
pi install npm:pi-artifact-cards
```

在已打开的 Pi 会话里运行 `/reload`。

只想试用一次且不写入设置，可运行以下命令。

```sh
pi -e npm:pi-artifact-cards
```

## 试一试

> Update the Atlas landing page and publishing schedule. Create a launch announcement, checklist and app icon. Update the signup code and tests, too.

**Files** 列出五份发布素材。常规代码和测试改动不会单独出卡。

全屏模式下，点击 **▸ 2 more** 查看全部五份文件，点击 **▴ Show less** 收起卡片。普通模式显示全部文件。

## 打开文件

点击文件名打开文件，点击目录打开所在文件夹。终端不支持本地链接时，可使用 `/artifacts`。

列表按回复从新到旧展示当前会话分支的交付文件。只有一个文件时直接进入操作菜单。**Copy path** 复制绝对路径。

| 1. 选择文件 | 2. 选择操作 |
| --- | --- |
| ![在文件列表中选中 preview.html](./images/picker.png) | ![打开文件、打开所在文件夹或复制路径](./images/actions.png) |

## 哪些文件会出现在卡片里

在 Pi 交互模式下，插件会提示模型为每个交付文件单独写一行标记。下列两种写法会生成相同的 **Files** 条目，任选一种即可。请使用本地绝对路径或以 `~/` 开头的路径。

```text
:artifact[落地页]{path="~/project/launch/preview.html"}
:artifact[落地页](~/project/launch/preview.html)
```

普通路径、Markdown 链接和代码示例保留在正文里。如果模型漏掉了某个文件，可以请 Pi 明确交付它。单独交付的脚本也可以出卡。

## 看懂状态标签

- **NEW** 表示新建，**MOD** 表示修改。插件根据观察到的 Pi `write` 和 `edit` 操作判断。内容未变或无法确认时留空，窗口过窄时可能隐藏状态列。
- **Unavailable** 表示 Pi 无法访问文件。窗口极窄时显示 **!**。展开或收起卡片会刷新文件大小和可用性。

保存的标签反映交付当时的操作。链接打开该路径下当前的文件。卡片在 Git 仓库外也能使用。要查看工作区状态、逐行差异和提交历史，请使用 **Git**（`git status`、`git diff`、`git log`）。
