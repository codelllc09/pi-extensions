[English](../README.md) · **简体中文**

# pi-taskwatcher

在 pi 底栏实时显示**任意外部进程**的进度，任务卡住时看门狗还会主动
提醒 agent。进程只需写一个 JSON 文件；任何语言、任何机器、无需 pi
侧任何配置。

```
✓ Convert 153/153 100%   ◆ Transcribe 16/153 10% · 3.4h left
```

## 约定

pi 默认每 5 秒读取一次 `~/.pi/agent/status/<id>.json`。建议先写临时文件再重命名。
默认隔离模式下，新文件若没有 `owner`，需在发起任务的会话中用
`/task-status claim <id>` 认领，底栏才会显示。

```json
{"id":"asr","label":"Transcribe","done":16,"total":153,"note":"3.4h left","updated":1761234567}
```

```bash
echo '{"id":"x","label":"L","done":1,"total":10,"updated":'$(date +%s)'}' \
  > ~/.pi/agent/status/x.json
```

## CLI

以下示例在插件目录下运行，需已设置 `PI_SESSION_ID`。创建任务时传入会话 ID。
后续 CLI 更新保留归属。使用 `sync` 前，先为任务设置归属。

```bash
python3 scripts/task_status.py bump --id asr --label Transcribe --total 153 --owner "$PI_SESSION_ID"
python3 scripts/task_status.py set  --id asr --done 16 --total 153 --note "剩3.4h"
python3 scripts/task_status.py sync --id asr --total 153 --done-file out/_done.json
python3 scripts/task_status.py done --id asr
```

ID 须匹配 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`。`bump --by 0` 保持计数不变。
`sync --only-ok` 只统计数组元素或对象值中 `"ok": true`（布尔值）的条目。

CLI 通过状态目录下的 `.task_status.lock` 串行写入。插件和直接写 JSON
的脚本不使用这把锁，同一任务请避免混用多种写入方式。更新遇到不可读
或格式错误的状态文件会报错并保留原文件。`ls` 仍列出正常任务，出错时非零退出。

## 规则

底栏默认显示最近更新的 3 个任务。打勾表示已完成。未完成任务 180 秒无更新时标记
`stale`，任务 30 分钟无更新后隐藏。`/task-status` 列出扫描范围内的任务（含隐藏项）
和问题文件。`/task-status clear` 会删除状态目录中所有会话的 JSON 文件。

## Agent 工具

agent 可通过 `task_progress` 创建、递增、完成、删除、认领或释放任务。
`set` 的返回结果包含在脚本中更新进度的示例。

## 对话隔离

能获取会话 ID 时，底栏和看门狗默认只看本会话的任务。`set` 创建或替换任务时写入
当前会话 ID，`bump` 仅在新建任务时写入。直接更新 JSON 时需保留 `owner`。

活跃的无主任务会触发认领提示，已完成或已过期的任务只列在 `/task-status` 中。
可用 `/task-status claim <id>` 或 `task_progress` 的 `claim` 操作认领自己的任务。
`PI_TASK_SHOW_OWNERLESS=1` 会纳入无主任务，并在提醒前尝试认领。
`PI_TASK_ISOLATION=0` 关闭归属过滤。

## 看门狗

看门狗检查带有 `updated` 时间戳的未完成任务，包括底栏已隐藏的任务。
连续 `PI_TASK_WAKE_MIN` 分钟（默认 5 分钟）无更新时，发送一次 `followUp` 提醒。
时间戳变化后才会再次提醒。`kind:"bg"` 任务由 autobg 单独检查。

每条排队通知（stale 唤醒、wake、autobg）都携带构建时刻的时间戳
（本地时钟 + 显式 UTC 偏移）：排队消息可能延迟很久才送达，时间戳
让 agent 能判断消息里“N 分钟无进展”这类数字到底有多旧。

Pi 用 `followUpMode` 控制排队的 followUp 消息，默认 `"one-at-a-time"` 逐条投递。
在 `~/.pi/agent/settings.json` 中设置 `"followUpMode": "all"` 可一起投递。
`steeringMode` 控制 steer 消息。

autobg 在 `PI_AUTOBG_WAKE_BATCH_MS` 窗口内合并 followUp 通知（默认 2 秒）。
加入下一条会超过 12000 字符时，先发出已有通知。会话关闭或轮次结束时有消息
排队，也会立即发出已有通知。steer 消息直接发送。

## Autobg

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

`PI_TASK_STATUS_DIR` · `PI_TASK_MAX` · `PI_TASK_REFRESH_MS`（下限 500ms）·
`PI_TASK_HIDE_MIN` · `PI_TASK_STALE_SEC` · `PI_TASK_WAKE`（"0" 关闭看门狗）·
`PI_TASK_WAKE_MIN` · `PI_TASK_MAX_FILE_KB` · `PI_TASK_MAX_FILES` · `PI_TASK_ISOLATION` ·
autobg: `PI_AUTOBG_DEMOTE_MS` · `PI_AUTOBG_STALL_S` · `PI_AUTOBG_ABORT_S` ·
`PI_AUTOBG_MAX_AUTO_ABORTS` · `PI_AUTOBG_NEVER_ABORT`（工具名用逗号分隔）·
`PI_AUTOBG_MAX_STALL_NOTES` · `PI_AUTOBG_BG_STUCK_S` · `PI_AUTOBG_WAKE_BATCH_MS`（下限 100 ms）·
`PI_AUTOBG_BASH` · `PI_AUTOBG_DIR` · wake: `PI_WAKE_MAX`（5）· `PI_WAKE_MIN_S`（60）

`PI_AUTOBG_ABORT_S` 和 `PI_AUTOBG_BG_STUCK_S` 的下限都是 60 秒。
设为 0 时，插件会在启动时提示，并分别恢复为 600 秒和 1800 秒。

## 保证

- 轮询异步读取状态文件，限制单文件大小和每轮读取数量。
- 每次刷新结束后再安排下一次轮询。轮询定时器本身不会阻止进程退出。
- **绝不静默失败** —— 问题文件（持续损坏、超大、格式错误）被计数、公告一次、
  并列在 `/task-status`；刷新失败与看门狗投递失败会公告；无效环境变量会报告；
  CLI 误用（如 bump 不存在的任务）非零退出并带错误信息。

## 安装

```bash
pi install npm:pi-taskwatcher
```

## 测试

```bash
npm test
```

## 许可证

MIT — 见 [LICENSE](../LICENSE)。
