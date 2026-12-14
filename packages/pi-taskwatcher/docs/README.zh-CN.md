[English](../README.md) · **简体中文**

# pi-taskwatcher

在 pi 底栏查看批处理进度，让长时间运行的 bash 命令自动转入后台，
也可以用 `/wake` 设置一次性提醒。

```text
✓ Convert 153/153 100%   ◆ Transcribe 16/153 10% · 3.4h left
```

## 安装

```bash
pi install npm:pi-taskwatcher
```

## 跟踪任务

agent 可在启动任务前调用 `task_progress` 的 `set` 操作，返回结果会说明
如何在脚本中上报进度。用 `bump` 增加计数，`done` 标记完成，`remove` 删除状态文件。

以下示例在插件目录下运行，`PI_SESSION_ID` 需设为任务所属的会话 ID。
可选的 `sync` 步骤会读取已有的 `out/_done.json`，统计 JSON 数组或对象的条目数。

```bash
python3 scripts/task_status.py bump --id asr --label Transcribe --total 153 --owner "$PI_SESSION_ID"
python3 scripts/task_status.py set  --id asr --done 16 --total 153 --note "剩3.4h"
python3 scripts/task_status.py sync --id asr --total 153 --done-file out/_done.json
python3 scripts/task_status.py done --id asr
```

Python CLI 保留已有归属。`set`、`bump`、`done` 可用 `--owner` 补上缺失的归属，
使用 `sync` 前请先设置。`bump --by 0` 保持计数不变。`sync --only-ok`
只统计带布尔值 `"ok": true` 的条目。

### 直接写 JSON

pi 默认每 5 秒读取一次 `~/.pi/agent/status/<id>.json`。
ID 须匹配 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`。先在同目录写临时文件，再重命名。
更新时保留 `owner`，并将 `updated` 设为当前 Unix 时间戳（秒）。

```json
{"id":"asr","label":"Transcribe","done":16,"total":153,"note":"3.4h left"}
```

默认隔离下，这个最小示例需要用 `/task-status claim asr` 认领。
由于缺少 `updated`，认领后不会因过期而隐藏，也不会触发停滞提醒。
`done` 和 `total` 必须是数字。缺少 `id` 时使用去掉 `.json` 的文件名。

只有 CLI 使用 `.task_status.lock`，同一任务请只用一种写入方式。
CLI 更新遇到不可读或格式错误的文件会报错并保留原文件。
CLI 的 `ls` 仍列出正常任务，出错时非零退出。

## 会话与可见性

- `/task-status` 列出扫描范围内各会话的任务（含隐藏项）和问题文件。
  **`/task-status clear` 会删除状态目录中所有会话的 JSON 文件。**
- `/task-status claim <id>` 将无主任务归入当前会话，拒绝认领其他会话的任务。
  `/task-status release <id>` 移除归属。agent 也可通过 `task_progress` 执行这两个操作。
- 有会话 ID 时，底栏和看门狗默认只关注本会话任务。
  隔离只影响显示和提醒，不限制写入。请为不同会话的任务使用不同的 ID。
- 隔离生效时，**agent 工具**的 `set` 在创建或替换任务时写入当前会话 ID，
  `bump` 仅在新建时写入。用 `bump` 或 `done` 更新已有任务会保留归属。
- 活跃的无主任务会触发认领提示，已完成或已隐藏的任务不会。
  `PI_TASK_SHOW_OWNERLESS=1` 会纳入无主任务，并在提醒前尝试认领。
  缺少会话 ID 或设置 `PI_TASK_ISOLATION=0` 时，底栏和看门狗关注所有任务。

## 进度与提醒

底栏默认显示符合条件且最近更新的 3 个任务。打勾表示完成。
未完成任务超过 180 秒无更新时标记 `stale`，超过 30 分钟无更新后从底栏隐藏。

看门狗仍检查隐藏任务。默认情况下，未完成任务 5 分钟无更新时，
看门狗会将一条 `followUp` 提醒加入队列。每次刷新最多发送一条，
同一任务的 `updated` 变化后才会再次提醒。`kind: "bg"` 任务由 autobg 单独检查。

排队提醒带有生成时的本地时间和 UTC 偏移。收到延迟的提醒时，请先复查任务状态。

Pi 用 `followUpMode` 控制排队的 followUp 消息，默认 `"one-at-a-time"` 逐条投递。
在 `~/.pi/agent/settings.json` 中设置 `"followUpMode": "all"` 可一起投递。
`steeringMode` 控制 steer 消息。

autobg 在 `PI_AUTOBG_WAKE_BATCH_MS` 窗口内合并 followUp 通知（默认 2 秒）。
加入下一条会超过 12000 字符时，先发出已有通知。会话关闭或轮次结束时有消息
排队，也会立即发出已有通知。单条通知不会拆分，steer 消息直接发送。

## Autobg

用 `/autobg` 查看当前转入后台的 bash 任务。

bash 命令先在前台运行，达到 `PI_AUTOBG_DEMOTE_MS`（默认 120 秒）或更短的显式
超时时间后转入后台。前台可按 Esc 中止。转入后台后的输出写入
`~/.pi/agent/bg/<id>.log`。命令结束时，原会话若仍打开，会收到退出码、用时和日志
末尾内容。即使会话已关闭，仍会写入最终状态。

会话期间，autobg 检查日志大小。连续 `PI_AUTOBG_BG_STUCK_S`（默认 30 分钟）
没有变化时提醒一次。文件大小变化后可再次提醒。

**工具静默。** 受监视的工具每次报告进度都会重新计时。静默达到
`PI_AUTOBG_STALL_S`（默认 180 秒）时，autobg 提醒用户并发送 steer 消息。
达到 `PI_AUTOBG_ABORT_S`（默认 600 秒）时，请求 pi 中止本轮运行。
`PI_AUTOBG_NEVER_ABORT` 指定免于自动中止的工具。每种工具分别限制静默提醒次数
（`PI_AUTOBG_MAX_STALL_NOTES`，默认 2）和尝试中止次数（`PI_AUTOBG_MAX_AUTO_ABORTS`，默认 2）。

会话启动或 MCP 注册表变化时，autobg 检查服务配置。对未显式指定 `config.timeout`
的服务，每个插件实例按服务名提示一次。Pi 1.10.0 的默认值为 60 秒。

宿主支持 `ui_prompt_start` 和 `ui_prompt_end` 时，`ctx.ui` 弹窗会暂停所有受监视工具的
停滞提醒和自动中止，关闭后重新计算静默时间。后台 bash 检查和 MCP 超时不受影响。

**让位模式。** 设置 `PI_AUTOBG_BASH=off` 或使用 `pi --gondolin` 时，bash 由 pi
或其他扩展执行。autobg 仍检查静默情况，不接管命令转后台。MCP 超时提示照常。

清理默认在会话启动 30 秒后首次执行，此后每小时一次。清理范围包括已完成且
超过 60 分钟未更新的 `kind: "bg"` 状态文件（`bg-*.json`），以及日志目录中
超过 24 小时未修改的所有 `.log` 文件。请使用独立的日志目录。

## Wake

用 `/wake` 在当前会话中设置一次性提醒。

```text
/wake 30m 检查构建结果        # 按秒、分钟或小时指定延迟
/wake 14:00 看看测试跑完没有  # 本地时间
/wake list                    # 查看待触发列表
/wake cancel w1               # 取消
```

相对延迟最短为 `PI_WAKE_MIN_S`（默认 60 秒），最长为 24 小时。指定本地时刻时，
若该时刻已过或距现在不超过最短延迟，则顺延至明天。提醒只保存在内存中，
最多同时等待 `PI_WAKE_MAX` 个（默认 5 个）。会话结束时取消待触发的提醒并报告数量。

## 环境变量

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `PI_TASK_STATUS_DIR` | `~/.pi/agent/status` | 状态目录 |
| `PI_TASK_MAX` | `3` | 底栏任务数上限 |
| `PI_TASK_REFRESH_MS` | `5000` | 轮询间隔（至少 500 毫秒） |
| `PI_TASK_HIDE_MIN` | `30` | 底栏隐藏阈值（分钟） |
| `PI_TASK_STALE_SEC` | `180` | 标记停滞的阈值（秒） |
| `PI_TASK_WAKE` | `1` | 设为 0 关闭任务停滞提醒 |
| `PI_TASK_WAKE_MIN` | `5` | 停滞提醒阈值（分钟） |
| `PI_TASK_MAX_FILE_KB` | `64` | 扫描单个文件的大小上限（KiB） |
| `PI_TASK_MAX_FILES` | `200` | 每次扫描的文件数上限 |
| `PI_TASK_ISOLATION` | `1` | 按归属过滤 |
| `PI_TASK_SHOW_OWNERLESS` | `0` | 纳入无主任务 |
| `PI_AUTOBG_BASH` | 未设置 | 设为 `off` 让其他工具执行 bash |
| `PI_AUTOBG_DEMOTE_MS` | `120000` | 命令转后台的等待时间（毫秒） |
| `PI_AUTOBG_DIR` | `~/.pi/agent/bg` | 专用日志目录 |
| `PI_AUTOBG_TOUCH_S` | `30` | 后台状态更新及日志检查间隔（秒） |
| `PI_AUTOBG_BG_STUCK_S` | `1800` | 日志大小不变的提醒阈值（秒） |
| `PI_AUTOBG_CLEANUP` | `1` | 设为 0 禁用自动清理 |
| `PI_AUTOBG_KEEP_DONE_MIN` | `60` | 已完成后台任务的状态保留时间（分钟） |
| `PI_AUTOBG_KEEP_LOG_H` | `24` | 日志保留时间（小时） |
| `PI_AUTOBG_TICK_MS` | `5000` | 工具静默检查间隔（毫秒） |
| `PI_AUTOBG_STALL_S` | `180` | 工具静默提醒阈值（秒） |
| `PI_AUTOBG_ABORT_S` | `600` | 请求中止的静默阈值（秒） |
| `PI_AUTOBG_NEVER_ABORT` | `—` | 免于自动中止的工具名，逗号分隔 |
| `PI_AUTOBG_MAX_AUTO_ABORTS` | `2` | 每种工具尝试中止的次数上限 |
| `PI_AUTOBG_MAX_STALL_NOTES` | `2` | 每种工具静默提醒的次数上限 |
| `PI_AUTOBG_WAKE_BATCH_MS` | `2000` | 合并通知的时间窗口（至少 100 毫秒） |
| `PI_WAKE_MAX` | `5` | 待触发提醒数上限 |
| `PI_WAKE_MIN_S` | `60` | 最短延迟（秒） |

`PI_AUTOBG_ABORT_S` 和 `PI_AUTOBG_BG_STUCK_S` 的下限都是 60 秒。
设为 0 时，插件会在启动时提示，并分别恢复为 600 秒和 1800 秒。

## 测试

```bash
npm test
npm run check:arch
```

## 许可证

MIT — 见 [LICENSE](../LICENSE)。
