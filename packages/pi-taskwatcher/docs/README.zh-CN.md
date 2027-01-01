[English](../README.md) · **简体中文**

# pi-taskwatcher

在 pi 底栏查看批处理进度，让长时间运行的 bash 命令自动转入后台，
也可以用 `/wake` 设置一次性提醒。

```text
✓ Convert 153/153 100%   ◆ Transcribe 16/153 10% · 3.4h left
```

![Pi 底栏中的任务进度 chip](./images/footer.png)

## 安装

```bash
pi install npm:pi-taskwatcher
```

## 跟踪任务

agent 用 `task_progress` 创建任务（`set`）、增加计数（`bump`）、标记完成（`done`）
或删除状态文件（`remove`）。`set` 的返回结果会说明如何在脚本中上报进度。
会话隔离生效时，工具用 `done` 新建的任务归当前会话。工具和 CLI 都可在标记完成时更新名称。

底栏默认显示本会话最近更新的 3 个任务，打勾表示完成。未完成任务 3 分钟无更新时
标记 `stale`，5 分钟无更新时提醒 agent 一次，进度更新后才会再次提醒。
30 分钟无更新后，任务从底栏隐藏，仍可触发提醒。

| 命令 | 用途 |
| --- | --- |
| `/task-status` | 刷新底栏并列出各会话的任务（含隐藏项）和问题文件 |
| `/task-status claim <id>` | 将无主任务认领到当前会话 |
| `/task-status release <id>` | 移除任务归属 |
| `/task-status clear` | **删除状态目录中所有会话的 JSON 文件**。目录无法读取时会报错。 |

会话隔离只影响底栏和提醒。请使用不同的任务 ID，避免 agent 的 `set` 覆盖其他会话的任务。
多个会话同时认领同一无主任务时，只有一个能成功。
重新绑定同一会话会保留待处理的更新和提醒记录。切换会话时会刷新底栏，即使新会话没有任务。
关闭会话或切换会话 ID 会取消待处理的任务变更和提醒，SDK 绑定前后均生效。已写入的变更保留。新会话绑定前创建的任务初始无主。绑定前，`/task-status` 只列出任务，不更新底栏、自动认领或发送提醒。
会话隔离生效时，设置 `PI_TASK_SHOW_OWNERLESS=1` 后只有认领成功的会话会发送提醒。

### 从脚本上报进度

在插件目录下运行以下示例，先将 `PI_SESSION_ID` 设为任务所属的会话 ID。
可选的 `sync` 步骤统计已有 JSON 数组或对象的条目数，加 `--only-ok` 则只统计
带 `"ok": true` 的条目。

```bash
python3 scripts/task_status.py bump --id asr --label Transcribe --total 153 --owner "$PI_SESSION_ID"
python3 scripts/task_status.py set  --id asr --done 16 --total 153 --note "剩3.4h"
python3 scripts/task_status.py sync --id asr --total 153 --done-file out/_done.json
python3 scripts/task_status.py done --id asr
```

Windows 上用 `python` 代替 `python3`；`set` 的返回结果会按当前平台给出
解释器和带引号的脚本路径。

同一台机器上，CLI 和 pi 共用任务锁。CLI 保留已有归属，使用 `sync` 前请先设置。
`sync` 获取锁后才读取结果文件。Windows 下状态文件被占用时，两者都会在锁内短暂重试替换。

总量为正时，`bump` 最多增加到总量。已有计数超过总量时，继续递增或执行 `done` 都保留原计数。
总量未知时，`done` 使用传入的总量，否则以当前计数为总量。进度为 `0/0` 时需提供正总量。

### 直接写 JSON

直接写入会绕过任务锁，仅在没有其他写入者时使用。
pi 默认每 5 秒读取一次 `~/.pi/agent/status/<id>.json`。
ID 须匹配 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`。

```json
{"id":"asr","label":"Transcribe","done":16,"total":153,"note":"3.4h left"}
```

用 `/task-status claim asr` 认领示例任务。更新时保留 `owner`，将 `updated`
设为当前 Unix 时间戳（秒），先在同目录写临时文件再重命名。
缺少 `updated` 时，任务不会因过期而隐藏，也不会触发停滞提醒。

## Autobg

Windows 下用 Git Bash 执行静默提醒中的进程命令。

bash 命令默认运行 2 分钟后转入后台。若显式设置了更短的超时时间，则提前转入后台。
前台可按 Esc 中止。转入后台后，用 `/autobg` 查看任务，或读取 `~/.pi/agent/bg/<id>.log`。
删除状态文件后，后台命令继续运行，日志和完成通知保留。Autobg 不会重建该文件。
命令退出时若等待任务锁超时，autobg 会照常发送完成通知，1 秒后再尝试写入一次最终状态。

- 每份日志默认上限 64 MiB。超限时提醒一次，在日志中标记截断，命令继续运行。
  两条输出管道都关闭后，在上限内补写最近的输出（最多 32 KiB）。
- stdout 和 stderr 连续 30 分钟无输出时提醒 agent。shell 退出时，若原会话仍打开，
  会收到退出码、用时和最近的输出。
- 在 pi 1.10.0 和 1.11.0 中，宿主开始关闭插件时，autobg 就暂停发送通知，无需等其他插件关闭。
  退出 pi、切换或派生会话时，取消原会话的待发通知，`/reload` 期间也一样。
- `/reload` 期间后台命令继续运行。autobg 暂存重载前和重载期间的待发通知，等所有插件加载完再发送。
  多次重载重叠时，由最后生效的实例按自己的时间窗口合并发送。
  60 秒内未接管则丢弃暂存通知，停止跟踪原有命令。
- 用 `PI_AUTOBG_BASH=off pi` 启动时，bash 由 pi 或其他扩展执行。
  autobg 仍会检查命令是否停滞，但不会将命令转入后台。
- 受监视的工具 3 分钟无进度时，autobg 发出警告，10 分钟无进度时请求 pi 中止本轮运行。
  可用 `PI_AUTOBG_NEVER_ABORT` 指定豁免工具。宿主支持时，弹窗会暂停计时。
  autobg 也会提示哪些 MCP 服务未显式设置超时。

**请使用独立的日志目录。** 默认清理该目录下超过 24 小时未修改的**所有 `.log` 文件**，
跳过仍在写入的日志。已完成的后台任务状态文件超过 1 小时未更新后清理。

## Wake

用 `/wake` 在当前会话中设置一次性提醒。

```text
/wake 30m 检查构建结果        # 按秒、分钟或小时指定延迟
/wake 14:00 看看测试跑完没有  # 本地时间
/wake list                    # 查看待触发列表
/wake cancel w1               # 取消
```

相对延迟默认最短 60 秒，最长 24 小时。指定的本地时刻已过或距现在不超过最短延迟时，
顺延至明天。会话关闭后，所有待触发的提醒都会取消。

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
| `PI_TASK_SHOW_OWNERLESS` | `0` | 纳入无主任务，提醒前尝试认领 |
| `PI_AUTOBG_BASH` | 未设置 | 设为 `off` 让 pi 或其他扩展执行 bash |
| `PI_AUTOBG_DEMOTE_MS` | `120000` | 命令转后台的等待时间（毫秒） |
| `PI_AUTOBG_DIR` | `~/.pi/agent/bg` | 专用日志目录 |
| `PI_AUTOBG_TOUCH_S` | `30` | 后台状态更新及静默检查间隔（秒） |
| `PI_AUTOBG_BG_STUCK_S` | `1800` | 后台无输出的提醒阈值（秒） |
| `PI_AUTOBG_CLEANUP` | `1` | 设为 0 禁用自动清理 |
| `PI_AUTOBG_KEEP_DONE_MIN` | `60` | 已完成后台任务的状态保留时间（分钟） |
| `PI_AUTOBG_KEEP_LOG_H` | `24` | 日志保留时间（小时） |
| `PI_AUTOBG_MAX_LOG_KB` | `65536` | 单个日志大小上限（KiB） |
| `PI_AUTOBG_TICK_MS` | `5000` | 工具静默检查间隔（毫秒） |
| `PI_AUTOBG_STALL_S` | `180` | 工具静默提醒阈值（秒） |
| `PI_AUTOBG_ABORT_S` | `600` | 请求中止的静默阈值（秒） |
| `PI_AUTOBG_NEVER_ABORT` | `—` | 免于自动中止的工具名，逗号分隔 |
| `PI_AUTOBG_MAX_AUTO_ABORTS` | `2` | 每种工具尝试中止的次数上限 |
| `PI_AUTOBG_MAX_STALL_NOTES` | `2` | 每种工具静默提醒的次数上限 |
| `PI_AUTOBG_WAKE_BATCH_MS` | `2000` | 合并通知的时间窗口（至少 100 毫秒） |
| `PI_WAKE_MAX` | `5` | 待触发提醒数上限 |
| `PI_WAKE_MIN_S` | `60` | 最短延迟（秒） |

`PI_AUTOBG_ABORT_S` 和 `PI_AUTOBG_BG_STUCK_S` 低于 60 秒时恢复默认值，设为 0 也不会关闭检查。

## 许可证

MIT — 见 [LICENSE](../LICENSE)。
