[English](../README.md) · **简体中文**

# pi-extensions

[Pi](https://pi.dev) 扩展的 monorepo。

| 包 | 功能 |
|---|---|
| [`pi-artifact-cards`](../packages/pi-artifact-cards/docs/README.zh-CN.md) | 从 Pi 回复中打开本轮交付的文件，用 `/artifacts` 找回之前的文件 |
| [`pi-audio-input`](../packages/pi-audio-input/docs/README.zh-CN.md) | 录音或导入音频、试听波形、本地或可选云端转写 |
| [`pi-clean-view`](../packages/pi-clean-view/docs/README.zh-CN.md) | 工作时显示思考和工具调用，完成后自动收起 |
| [`pi-copy-reply`](../packages/pi-copy-reply) | 把任意一个历史回合的最终回复复制到剪贴板（`/copy-reply` 选择器、最近一条、倒数第 N 条） |
| [`pi-img-paste`](../packages/pi-img-paste) | 贴图：`[figN]` 标签、图片 chip、缩略图、终端内查看器 |
| [`pi-inapp-browser`](../packages/pi-inapp-browser/docs/README.zh-CN.md) | 隐藏的应用内浏览器工具：打开网页、执行页面 JS，卡片实时显示截图和终端缩略图 |
| [`pi-quote-blocks`](../packages/pi-quote-blocks) | Codex 式引用块：选中一段话，在编辑器上方生成引用卡片 |
| [`pi-moderation-guard`](../packages/pi-moderation-guard/docs/README.zh-CN.md) | provider 判定历史图片敏感而拦截请求时，移除该图并继续对话 |
| [`pi-session-topics`](../packages/pi-session-topics) | 底栏的会话主题 + 滚动的最近 3 条摘要 chip |
| [`pi-taskwatcher`](../packages/pi-taskwatcher) | 后台任务进度 chip、bash 自动转后台、卡死工具看门狗、唤醒 |
| [`pi-tui-md-renderer`](../packages/pi-tui-md-renderer/docs/README.zh-CN.md) | 助手回复默认使用 Minimal 样式，支持逐块复制代码和原位显示本地图片 |
| [`pi-turn-navigator`](../packages/pi-turn-navigator/docs/README.zh-CN.md) | 在全屏对话边缘预览并跳转到各轮提问，可选左侧或右侧 |
| [`pi-turn-stats`](../packages/pi-turn-stats/docs/README.zh-CN.md) | 运行时实时显示 Working 耗时（思考/工具拆分），回复下方显示工具调用、失败数、token 用量和完成时间 |

## 推荐安装的第三方包

不在本仓维护；用 `pi install npm:<name>` 安装。

| 包 | 功能 |
|---|---|
| [`pi-web-access`](https://github.com/nicobailon/pi-web-access) | 网页搜索、抓取、PDF 提取、YouTube 与本地视频分析 |
| [`pi-mcp-adapter`](https://github.com/nicobailon/pi-mcp-adapter) | MCP（Model Context Protocol）适配器 |
| [`pi-subagents`](https://github.com/nicobailon/pi-subagents) | 单代理委派、脚本化多代理工作流 |
| [`@avifen/computer-use-linux`](https://github.com/agent-sh/computer-use-linux) | Linux 桌面原生控制：AT-SPI 树、截图、窗口定位、输入 |
| [`pi-cc-steer`](https://github.com/panbergco/pi-cc-steer) | Claude Code 风格的中途转向 |
| [`pi-session-switch`](https://github.com/w-winter/dot314) | 会话选择器加实时预览（`/switch-session`） |
| [`@howaboua/pi-live-voice`](https://github.com/IgorWarzocha/howaboua-agent-stuff) | 实时语音、听写和局域网远程控制 |
| [`@narumitw/pi-starship`](https://github.com/narumiruna/pi-extensions) | Starship 风格的 TOML 底栏，支持 Nerd Font 图标与 preset |
| [`@narumitw/pi-usage`](https://github.com/narumiruna/pi-extensions) | 供应商用量、限额、重置时间、API 余额 |
| [`@juicesharp/rpiv-ask-user-question`](https://github.com/juicesharp/rpiv-mono) | 带类型选项的结构化问卷 |
| [`cc-safety-net`](https://github.com/kenryu42/cc-safety-net) | 拦截破坏性命令和敏感文件访问 |

## 安装

在 Bash 中运行，确保 PATH 能找到 `pi` 和 `python3`。Windows 用 Git Bash 和 `python`（Python 3）。
两个脚本都安装到用户级 pi 配置（`~/.pi/agent/settings.json`）。
均支持带或不带字节顺序标记（BOM）的 UTF-8 JSON。
任一安装或锁定检查失败，脚本以非零状态退出。更新筛选规则期间若设置有变动，请等其他写入结束后重试。

```bash
./install-these-pkgs.sh          # 只装维护中的包，已发布的走 npm，私有包用本克隆目录
./install-recommended-pkgs.sh    # 上面推荐的第三方包
```

两者都支持 `-n`，只打印命令不执行。`install-these-pkgs.sh --checkout` 从克隆目录安装同一批维护中的包。单个包也能按需下载，移入 `~/.pi/agent/extensions/<name>/` 或项目目录下的指定位置。

两个脚本按名称匹配 npm 包，支持作用域和版本号。已在 `settings.json` 和 `~/.pi/agent/npm/package.json` 中声明的包沿用锁定版本。`settings.json` 指定精确版本时，脚本会报告清单中的精确版本冲突，并在 npm 安装后核对实际版本。补装缺失的依赖时，`pi install` 保留 `settings.json` 中的版本号或版本范围。

推荐安装脚本只在 `pi-subagents` 未设置 `skills` 时排除 `council-mode`，保留已有的筛选规则和其他包选项。若设置文件有多个硬链接，请手动添加筛选规则以保留这些链接。

## 许可证

MIT
