[English](../README.md) · **简体中文**

# pi-extensions

[Pi](https://pi.dev) 扩展的 monorepo。`packages/` 下每个包都是独立的 npm 包，各有自己的版本和 changelog。

| 包 | 功能 |
|---|---|
| [`pi-copy-reply`](../packages/pi-copy-reply) | 把任意一个历史回合的最终回复复制到剪贴板（`/copy-reply` 选择器、最近一条、倒数第 N 条） |
| [`pi-img-paste`](../packages/pi-img-paste) | 贴图：`[figN]` 标签、图片 chip、缩略图、终端内查看器 |
| [`pi-nerdfont-unescape`](../packages/pi-nerdfont-unescape) | TUI 里的 Nerd Font 图标：ASCII 转义协议、代码段保护、输入转义 |
| [`pi-quote-blocks`](../packages/pi-quote-blocks) | Codex 式引用块：选中一段话，在编辑器上方生成引用卡片 |
| [`pi-session-topics`](../packages/pi-session-topics) | 底栏的会话主题 + 滚动的最近 3 条摘要 chip |
| [`pi-stderr-guard`](../packages/pi-stderr-guard) | 只读检查命令丢弃 stderr 时提醒，避免把空输出当成不存在 |
| [`pi-taskwatcher`](../packages/pi-taskwatcher) | 后台任务进度 chip、bash 自动转后台、卡死工具看门狗、唤醒 |
| [`pi-transcribe`](../packages/pi-transcribe) | 一个 `transcribe()` 工具：音视频里的语音变成带时间戳的文本 |
| [`pi-write-guard`](../packages/pi-write-guard) | `write` 工具先读后写：不许覆盖没读过或读后变过的文件 |

## 推荐安装的第三方包

不在本仓维护；用 `pi install npm:<name>` 安装。

| 包 | 功能 |
|---|---|
| [`pi-web-access`](https://github.com/nicobailon/pi-web-access) | 网页搜索、抓取、PDF 提取、YouTube 与本地视频分析 |
| [`pi-mcp-adapter`](https://github.com/nicobailon/pi-mcp-adapter) | MCP（Model Context Protocol）适配器 |
| [`pi-subagents`](https://github.com/nicobailon/pi-subagents) | 单代理委派、脚本化多代理工作流 |
| [`@agent-sh/computer-use-linux`](https://github.com/agent-sh/computer-use-linux) | Linux 桌面原生控制：AT-SPI 树、截图、窗口定位、输入 |
| [`pi-cc-extensions`](https://github.com/minuque/pi-cc-extensions) | Claude Code 风格的 TUI 输出 |
| [`pi-cc-steer`](https://github.com/panbergco/pi-cc-steer) | Claude Code 风格的中途转向 |
| [`@narumitw/pi-usage`](https://github.com/narumiruna/pi-extensions) | 供应商用量、限额、重置时间、API 余额 |
| [`@juicesharp/rpiv-ask-user-question`](https://github.com/juicesharp/rpiv-mono) | 带类型选项的结构化问卷 |
| [`cc-safety-net`](https://github.com/kenryu42/cc-safety-net) | 拦截破坏性命令和敏感文件访问 |

## 规则

- 包之间禁止互相 import：Pi 按包加载，各有独立 module root。要共享代码，另行发包。
- 每个包把它用到的宿主包列在 `peerDependencies`。

## 开发

```bash
npm install
npm run check        # 每个包的 typecheck + 测试
```

`npm test` 还会跑两个 CI 跳过的本地门禁：pi-transcribe 的 ASR 套件（需要本地 funasr 环境）和 pi-taskwatcher 的看门狗阈值套件（要等几分钟）。

## 发版

发布在 GitHub Actions 上用 OIDC 完成，没有 npm token。改包版本（连带 lockfile），提交，然后每个包推一个 tag，以目录名命名：

```text
pi-img-paste@v0.1.0
```

tag 逐个推：一次推送超过 3 个 tag，GitHub 不创建 push 事件。

## 许可证

MIT
