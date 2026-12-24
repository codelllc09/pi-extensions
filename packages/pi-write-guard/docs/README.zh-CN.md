[English](../README.md) · **简体中文**

# pi-write-guard

拦截 pi `write` 工具对"本会话没读过"或"读后在磁盘上变过"的已有非空文件的覆盖。

```
write blocked: src/app.ts already exists (4120 bytes) and has not been read this
session. Read it first, then overwrite — or use edit for targeted changes.
```

各会话独立记录读写。启动或关闭一个会话不影响其他会话。即使工具调用 ID 重复，也会忽略上一会话迟到的结果。

## 为什么

`write` 用模型内存里的内容整文件替换。视图过期或不完整时，整段内容会无声丢失。Claude Code 有"写前必读"规则，本扩展把它移植到 pi。

## 规则

对已有非空文件的 `write`，只有两种情况放行：本会话读过它、且 mtime 没变；或本会话自己写过/改过它（自己的写入会刷新记录，连续写不会自锁）。新文件、空文件永远放行。被拦时返回可操作的 reason；`edit` 从不拦。

按 Pi 的规则处理 `file://`、`~` 和文件名中的空格。Pi 1.10 去掉开头的一个 `@` 并将 Unicode 空格转为普通空格，Pi 1.11 原样保留。Windows 下还按文件系统实际名称匹配大小写，支持 Git Bash、WSL 和 Cygwin 盘符路径。

在 Pi 1.10 和 1.11 中，使用备用 Unicode 拼写读取成功时，只记录 Pi 选中的文件。读取期间若目标或修改时间发生变化，写入前需重新读取。

## 安装

```bash
pi install ~/Work/pi-extensions/packages/pi-write-guard
```

临时关闭：`PI_WRITE_GUARD=off`。
