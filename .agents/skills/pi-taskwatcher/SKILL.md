---
name: pi-taskwatcher
description: 仅当任务提到 pi-taskwatcher 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-taskwatcher — 插件专属须知

## 不变量（违反即 bug）

1. **绝不阻塞 TUI 事件循环**：文件访问走 `fs/promises`（仅启动期一次性探测可同步）；热路径（refresh / render / tool execute）禁止 CPU 密集或大内存操作。
2. **绝不自旋**：用户可配数值必须过 `envNum()`（非数或低于 min → 默认值并公告；高于 max → 钳到 max）；`PI_TASK_REFRESH_MS` 下限 500ms；轮询用自重排 `setTimeout`，不重叠。
3. **绝不僵尸**：定时器的 ref/unref 必须刻意选择——清理/轮询类 `unref()`（泄漏的定时器不得吊住进程），待投递通知类必须 ref（空闲事件循环会跳过 unref 定时器）；`session_start` 重入先清旧定时器；每条 settle 路径 `clearTimeout`；扩展加载后进程必须能自行退出（测试有僵尸防护）。
4. **绝不静默失败**：`catch` 至少做一件事——计数并最终公告 / `notify` / `isError`；新增失败路径必须配“会响”的测试；CLI 误用非零退出 + stderr。
5. **状态文件是对外协议**：`~/.pi/agent/status/<id>.json` 改字段要向后兼容，容忍未知字段；连续 `BAD_AFTER_TICKS` 次读不出来才算问题文件，半写文件是正常瞬态。
6. **看门狗语义**：每个 update-level 只 nudge 一次，有真进展才重新武装，每拍最多 `MAX_NUDGES_PER_TICK` 条；唤醒集 = 本会话全部任务，`HIDE_AFTER_S` 只淡出 chip；`kind:"bg"` 跳过 stale-nudge；投递失败必须公告。
7. **对话隔离**：owner 只在创建路径写入，绝不隐式收养；footer 与唤醒只看本会话任务；未标记的活任务公告一次并给 claim 指引，已完成/过期的无主文件只列出不公告；claim 拒绝已有归属的任务。

## 模块

- `taskwatcher.ts`：状态文件渲染、`task_progress` 工具、stale nudge、`/task-status`。
- `autobg.ts`：bash 自动降级后台（BashOperations 接缝）、通用工具静默观察、defer 模式（`PI_AUTOBG_BASH=off`）。
- `wake.ts`：`/wake`（v0.5.1 起；旧 `/wake-at` 已移除）一次性定时唤醒，会话内纯内存、不落盘；跨会话调度交给 cron。
- 三个入口互不 import（dependency-cruiser `entry-independence`）。

## 验证

- `npm test`：10 个套件全绿（本地约 12 分钟，含定时等待）；`npm run check:arch`。
- 测试观测走 `globalThis.__taskStatusTestHook` 探针；禁止为测试加 prod 分支逻辑。
- 当前版本 0.6.0；README 与 `docs/README.zh-CN.md` 的环境变量/行为表要同步。
