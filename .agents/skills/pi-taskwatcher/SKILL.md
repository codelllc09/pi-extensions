---
name: pi-taskwatcher
description: 仅当任务提到 pi-taskwatcher 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-taskwatcher

## 入口

pi 加载 `package.json` 中的三个入口，分别调用默认导出注册事件、命令和工具。入口之间禁止互相 import。
`task-files.ts` 供 taskwatcher 和 autobg 共用任务锁及原子写入，不注册为入口。

- `taskwatcher.ts` 从 `taskwatcher(pi)` 读起。`TaskWatcher.start` 启动轮询，`refresh` 刷新底栏并检查停滞。`/task-status` 与 `task_progress` 共用归属和保存逻辑。
- `autobg.ts` 负责 bash 转后台、日志和状态清理、工具静默检查及 MCP 超时提示。
- `wake.ts` 注册 `/wake`。提醒表和编号按插件实例保存。关闭会话只取消本实例的提醒，不能影响同进程的其他会话。

## 轮询和定时器

- 热路径使用异步文件访问，限制每轮读取数量和单文件大小。同步探测仅限加载期。轮询用 `setTimeout`，刷新结束再安排下一次，禁止重叠。重复启动不叠加定时器，关闭后旧回调不能重启轮询。
- 命令和工具遇到进行中的轮询时，等它结束后共享下一轮刷新。任务写入先解锁，再等待刷新。
- Windows 替换状态文件遇到占用时，工具和 CLI 在锁内最多重试 4 次，只重试替换，不重复计算进度。
- 轮询、清理和 `/wake` 定时器调用 `unref()`。autobg 的批次定时器保留引用，退出、切换或派生会话时取消待发通知。steer 消息不合并。
- pi 1.10.0 和 1.11.0 串行派发事件。仅在同步读取 `ctx.hasUI` 和 `pi.getActiveTools()` 时捕获 runner 和会话，立即恢复原型。只观察对应实例的 `emit`、`reload` 和 `dispose`。重复启动、关闭或交接结束时解除观察，保留其他插件的包装。无法观察时走常规事件。升级宿主后复测，有官方生命周期信号时改用官方 API。
- `/reload` 重新导入 autobg。用全局 `WeakMap` 按 `AgentSession` 实例交接 Bash 会话。内存 fork 会复用 `sessionManager`，仅在取不到宿主实例时用它作键。后台回调只持有 Bash 会话。
- 前置插件可在 autobg 启动前运行 bash，执行前确认归属。SDK 未调用 `bindExtensions()` 时没有启动事件，通过 `/autobg` 命令处理函数的身份找到新实例，勿代宿主启动其他插件。
- 关闭派发开始时停止发送。重载前已排队的通知保留原时间戳，重载期间暂存 UI 提醒和后续通知。重叠重载全部结束后由当前实例按新配置分批。60 秒未接管则丢弃暂存通知并停止跟踪原有命令。
- 退出、切换或直接销毁会话时撤销交接，用该次重载的定时器识别归属。旧实例迟到的关闭不能取消下一次交接。覆盖关闭、资源加载和插件启动期间的中断。
- 数值配置走各入口的 `envNum`。`PI_TASK_REFRESH_MS` 下限 500 毫秒。低于下限回退默认值，超上限时 taskwatcher 和 autobg 取上限，wake 回退默认值。

## 状态文件和会话归属

- 保持 `<id>.json` 向后兼容。要求数字 `done` 和 `total`，缺少 `id` 时从文件名补全。增量更新保留未知字段。先写同目录临时文件再重命名。
- CLI 的 `set`、`bump`、`done` 只用 `--owner` 补缺失归属，`sync` 不设置归属。更新遇到无效文件须保留原件并报错。`ls` 仍列出正常任务，出错时非零退出。
- `sync` 加锁后再读取普通结果文件，按最新内容计数，允许回退。CLI 与工具的 `bump` 仅在总量为正时限制正增量，递增和 `done` 均保留超额计数。总量未知时，`done` 取传入的正总量或已有完成数，均非正则报错并保留原件。
- 目录扫描连续读取失败达到 `BAD_AFTER_TICKS` 次才公告，问题文件可在 `/task-status` 查看。新增失败路径要有可观察的反馈和测试。CLI 误用应写 stderr 并非零退出。CLI 输出固定 UTF-8；命令配方按平台给解释器和带引号路径（Windows 用 `python`，jq 配方加存在性守卫）。
- 默认按会话归属筛选底栏和提醒。无会话 ID 或 `PI_TASK_ISOLATION=0` 时不过滤。`/task-status` 跨会话列出任务，`clear` 跨会话删除状态目录内的 JSON 文件。目录不存在视为空，其他读目录错误由命令直接报告，不依赖轮询。
- 隔离生效时，工具 `set` 创建或替换任务时写入当前归属，`bump` 和 `done` 只在新建时写入。工具和 CLI 的 `done` 传入新名称时更新，未传则保留。`claim` 可重复认领自己的任务，拒绝其他会话的任务。
- 以会话管理器和会话 ID 区分会话。同一会话重新绑定时保留监视器，刷新底栏。SDK 直接销毁会使上下文失效。每次调用按管理器和会话 ID 选择监视器。SDK 直接切换 ID 时不一定重绑，等锁和发布前也要核对当前 ID。新会话绑定前不启动轮询或分配归属。未绑定时 `/task-status` 仅按当前 ID 标注列表，只有绑定后的上下文可以刷新底栏、自动认领和发送提醒。
- 关闭会话时废弃原监视器。任务操作在拿锁后、发布前和发送提醒前复核会话，不撤回已发布的变更。
- taskwatcher、autobg 与 CLI 共用同机任务锁 `.task-<id>.lock/writer-<pid>`，用目录重命名获取和释放锁。锁内重读、检查归属并写回，解锁后再刷新。仅回收确认已退出进程的锁。直接写 JSON 绕过锁。
- 默认只对活跃无主任务提示认领。`PI_TASK_SHOW_OWNERLESS=1` 将无主任务纳入显示和检查。自动认领前复核进度，竞争失败或写入失败时不发提醒。
- 隐藏只影响底栏。看门狗跳过已完成、缺少时间戳及 `kind: "bg"` 的任务，按任务 ID 和 `updated` 去重，每轮最多发送 `MAX_NUDGES_PER_TICK` 条。投递失败要告警。

## bash 让位模式

- 默认接管 bash。`PI_AUTOBG_BASH=off` 或 `--gondolin` 任一出现即让位，不根据 `-e` 猜测。环境变量的其他值须告警，不能抵消 `--gondolin`。重复启动会话时不重复公告让位。
- 让位时不注册 `bash`，由 pi 或其他扩展执行。顶层 bash 调用沿用通用工具的静默告警和自动中止规则，PowerShell 与 MCP 的处理不变。
- 自动中止请求作用于整轮运行。让位时不接管进程转后台，禁止中止后自动重跑命令，以免重复执行有副作用的操作。Windows 下用 `taskkill /T` 结束命令进程树。

## 通知和后台任务

- 排队提醒标明生成时的本地时间和 UTC 偏移。autobg 合并 `followUp` 时把标题和分隔符计入长度。加入下一条会超过 `WAKE_BATCH_MAX_CHARS` 时先发送已有批次，不拆单条。轮次结束时若 pi 有待处理消息，也要发出已有批次。
- 工具报告进度时重计静默时间。宿主支持弹窗事件时，弹窗期间暂停静默告警和自动中止，关闭后重新计时。后台静默检查与 MCP 超时不受影响。缺少显式 `config.timeout` 的 MCP 服务，每个实例按服务名提示一次。
- 后台状态只在首次成功写入时创建。后续刷新和退出时在锁内重读，跳过已删除或已替换的任务，日志与通知照常处理。
- 仅最终写入等待任务锁超时时，延迟 1 秒重试一次。重试仍须加锁重读，不得延迟或重复发送完成通知。
- 后台日志超出 `PI_AUTOBG_MAX_LOG_KB` 才提醒并标记，首尾和标记共用限额。持续排空两条管道，内存只留最近 32 KiB。shell 退出后按原时机通知，管道关闭后补写尾部。
- 每段静默只提醒一次，stdout 或 stderr 收到数据即重新计时，截断后也一样。命令退出时等在途更新结束再写最终状态，原会话已关闭则不再通知。静默提醒的进程检查与终止命令按平台生成（Windows 用 `tasklist`/`taskkill /T`，在 Git Bash 中为单条命令设置 `MSYS2_ARG_CONV_EXCL='*'`）。
- 清理在会话启动 30 秒后首次运行，此后每小时一次。状态目录只删过期、已完成且 `kind: "bg"` 的 `bg-*.json`，日志目录按修改时间清理过期 `.log`。写日志和清理共用日志目录下的 `.log-<文件名>.lock`，管道关闭并写完后释放。清理拿锁后复查修改时间。

## 验证

在插件目录执行，测试包含真实定时等待。

```bash
../../node_modules/.bin/tsc --noEmit --allowImportingTsExtensions --skipLibCheck --strict --target es2023 --module nodenext taskwatcher.ts autobg.ts wake.ts
npm test
npm run test:slow
npm run check:arch
```

- `npm test` 为快速子集，与根目录 `check`、CI 相同；`npm run test:slow` 由 `tests/run-slow.mjs` 并行运行真实定时等待的慢测试（各自使用独立临时目录，默认并发 4，可用 `PI_TASK_SLOW_CONCURRENCY` 调整）。

- 测试使用独立临时目录，只清理自身创建的文件。可复用 `__taskStatusTestHook`、`__wakeTestHook`、`__wakeTestHookParse`，不要为测试增加生产分支。
- 版本和测试清单以 `package.json` 为准。环境变量和行为变更同步更新 `README.md` 与 `docs/README.zh-CN.md`。
