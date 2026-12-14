---
name: pi-taskwatcher
description: 仅当任务提到 pi-taskwatcher 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-taskwatcher

## 入口

pi 加载 `package.json` 中的三个入口，分别调用默认导出注册事件、命令和工具。入口之间禁止互相 import。

- `taskwatcher.ts` 从 `taskwatcher(pi)` 读起。`TaskWatcher.start` 启动轮询，`refresh` 刷新底栏并检查停滞。`/task-status` 与 `task_progress` 共用归属和保存逻辑。
- `autobg.ts` 负责 bash 转后台、日志和状态清理、工具静默检查及 MCP 超时提示。`PI_AUTOBG_BASH=off` 或 `--gondolin` 时只监视 bash 静默，不接管执行。
- `wake.ts` 注册 `/wake`。一次性提醒只保存在内存中，关闭会话时取消。

## 修改约束

- 热路径使用异步文件访问，限制每轮读取数量和单文件大小。同步探测仅限加载期。轮询用 `setTimeout`，刷新结束再安排下一次，禁止重叠。重复启动不叠加定时器，关闭后旧回调不能重启轮询。
- 轮询、清理和 `/wake` 定时器调用 `unref()`。autobg 待发送的通知批次保留引用，关闭时发出。steer 消息不合并。
- 数值配置走各入口的 `envNum`。`PI_TASK_REFRESH_MS` 下限 500 毫秒。低于下限回退默认值，超上限时 taskwatcher 和 autobg 取上限，wake 回退默认值。
- 保持 `<id>.json` 向后兼容。要求数字 `done` 和 `total`，缺少 `id` 时从文件名补全。增量更新保留未知字段。先写同目录临时文件再重命名。CLI 锁不覆盖插件或直接写入。
- 目录扫描连续读取失败达到 `BAD_AFTER_TICKS` 次才公告，问题文件可在 `/task-status` 查看。新增失败路径要有可观察的反馈和测试。CLI 误用应写 stderr 并非零退出。
- 默认按会话归属筛选底栏和提醒。无会话 ID 或 `PI_TASK_ISOLATION=0` 时不过滤。`/task-status` 跨会话列出任务，`clear` 跨会话删除状态目录内的 JSON 文件。
- 隔离生效时，工具 `set` 创建或替换任务时写入当前归属，`bump` 只在新建时写入。CLI 保留已有归属。`claim` 可重复认领自己的任务，拒绝其他会话的任务。
- 默认只对活跃无主任务提示认领。`PI_TASK_SHOW_OWNERLESS=1` 将无主任务纳入显示和检查，提醒前尝试认领。
- 隐藏只影响底栏。看门狗跳过已完成、缺少时间戳及 `kind: "bg"` 的任务，按任务 ID 和 `updated` 去重，每轮最多发送 `MAX_NUDGES_PER_TICK` 条。投递失败要告警。

## 验证

在插件目录执行，测试包含真实定时等待。

```bash
../../node_modules/.bin/tsc --noEmit --skipLibCheck --strict --target es2023 --module nodenext taskwatcher.ts autobg.ts wake.ts
npm test
npm run check:arch
```

- 测试使用独立临时目录，只清理自身创建的文件。可复用 `__taskStatusTestHook`、`__wakeTestHook`、`__wakeTestHookParse`，不要为测试增加生产分支。
- 版本和测试清单以 `package.json` 为准。环境变量和行为变更同步更新 `README.md` 与 `docs/README.zh-CN.md`。
