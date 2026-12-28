[English](../README.md) · **简体中文**

# pi-artifacts

直接从 Pi 回复中打开文件。**Files** 列出交付文件，**Changes** 汇总其余改动和增删行数。

> Prepare five launch files for Atlas and update the signup code.

![Pi 展示五份发布文件中的前三份，以及另外三处代码改动](./images/overview.png)

五份交付文件只列一次。**+9 −1** 仅统计三个代码文件的改动。

## 安装

在仓库根目录运行 `pi install ./packages/pi-artifacts`。已打开的 Pi 会话里执行 `/reload`。

只想试用一次，可运行 `pi -e ./packages/pi-artifacts`。

## 打开文件

终端支持本地链接时，点击文件名打开文件，点击标题栏中的目录打开文件夹。全屏模式下，点击 **▸ 2 more** 查看全部文件，点击 **▴ Show less** 收起。每张卡片独立展开。普通模式显示全部行。

![展开后的 Files 卡片包含五个文件链接、说明、大小和共享目录](./images/expanded.png)

查找先前交付的文件，或终端不支持点击链接时，运行 `/artifacts`。列表按回复从新到旧展示当前分支的交付文件。只有一个文件时直接进入第二步，可打开文件、打开目录或复制绝对路径。

| 1. 选择文件 | 2. 选择操作 |
| --- | --- |
| ![在文件列表中选中 preview.html](./images/picker.png) | ![在 preview.html 操作菜单中选中 Open folder](./images/actions.png) |

## 看懂卡片

- **NEW** 表示成功写入前路径不存在，**MOD** 表示已有文件发生变化。内容未变或无法确认时留空。窗口过窄时可能隐藏状态列。
- **Files** 根据模型的交付标记生成。插件在交互会话中自动提示模型添加标记。漏标的文件仍可能出现在 **Changes** 中。普通路径、Markdown 链接、代码示例和中断的回复保持原样。
- **Changes** 在所有排队追问结束后汇总一次，没有其余改动时隐藏。只统计本地成功的 `write` 和 `edit` 操作。Shell 命令和中断的任务不计入。文件恢复原文后不再列出。无法统计的行数或总数显示为 **—**。

交付标记示例为 `:artifact[Landing page]{path="~/project/launch/preview.html"}`。即使标记分散在多个段落之间，Pi 也会把同一条回复中的有效标记合成一张卡片。卡片会省略说明中重复的文件名、操作前缀和格式名。

Pi 比较大小受限的快照。其他进程同时写入同一文件可能影响结果。标签记录交付时观察到的操作，后续追问再次交付同一文件时重新判断。

## 重开会话

Pi 恢复已保存的标签，补全缺项的 Files 卡片。整张卡缺失时，文件以正文链接显示，也可通过 `/artifacts` 访问。在原工作目录重开原会话时，Changes 会排除相邻 Files 卡片中补回的文件。派生会话保留原摘要。插件不会改写已保存的回复。

展开或收起时刷新文件大小和可用性。文件失效时显示 **Unavailable**，窗口极窄时显示 **!**。
