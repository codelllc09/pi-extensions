[English](../README.md) · **简体中文**

# pi-stderr-guard

只读检查命令把 stderr 丢掉时，在 `bash` 工具结果末尾追加一行事实，避免把"空输出"当成"不存在"。

```
$ ls ~/.agents/skills/fleet 2>/dev/null
[stderr-guard] This command discarded stderr (2>/dev/null): an empty output may
mean "missing / not permitted" rather than "empty". To confirm, drop the
redirect or use ls -la / stat / readlink -f.
```

## 为什么

`ls x 2>/dev/null` 对"x 为空"、"x 不存在"、"x 是悬空软链"输出一模一样。模型读到这个输出就下"为空"或"没有"的结论，而这份证据本来就显示不出别的可能。本扩展不拦任何命令，只把命令藏掉的事实说出来。

## 何时触发

同时满足：

- 工具是 `bash`（含 codemode 嵌套调用）；
- 结果没有命令输出：有 `structuredContent` 时其 `output` 为空，没有时工具文本为 `(no output)`（可能后跟退出码行）。命令只要打印了内容就不提示；
- 命令某一段的首词是只读检查命令：`ls`、`cat`、`stat`、`readlink`、`test` / `[`、`find`、`grep` / `rg`、`wc`、`head`、`tail`、`diff`、`jq`……或 git 的只读子命令（`status`、`log`、`rev-parse`……）；
- 该段自身含 `2>/dev/null` 或 `2>&-`。`2>&1` 不吞 stderr，不算；复合命令里别的段上的重定向也不算，写在 `}`、`)`、`done`、`fi` 之后、单独成段的整组重定向不会归到组内命令上。

Windows 的 Git Bash 下也识别 `ls.exe`、`git.exe` 等命令及带空格的引号路径。

提醒同时写进 `structuredContent.output`，codemode 脚本打印嵌套 bash 结果时也能看到。

## 安装

```bash
pi install ~/Work/pi-extensions/packages/pi-stderr-guard
```

临时关闭：`PI_STDERR_GUARD=off`。

## 约束

运行时只用 `node:` 内置与 pi 宿主，无配置项。
