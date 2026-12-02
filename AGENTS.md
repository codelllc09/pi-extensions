# pi-extensions — agent 约定

mono-repo：`packages/<name>` 是独立的pi插件，各有 version 与中英 README，其中部分发布为npm包；
包之间禁止互相 import，共享逻辑另行发包。
宿主包（pi-coding-agent / pi-tui / pi-ai）进 peerDependencies（devDependencies 可另钉测试版本）；
devDependencies 里的宿主版本各包自钉，升级前复核该包用到的 API。

插件专属说明在 `.agents/skills/<插件>/SKILL.md`：**任务提到哪个插件就只读哪个 skill，
不提及不要加载**。这些 skill 随仓库管理，不随 npm 包发布。本文件只放所有包共用的规则。

## 共享规则

- 结论必须实测：未验证的断言不写进文档、提交信息或回复。
- README 只写当前事实；迁移原因、历史差异进 CHANGELOG。
- UX 对齐 pi 原生习惯；入口宁少勿多，一个功能一套实现。
- 斜杠命令在打字途中不可用；需要中途操作的交互做成快捷键或对话框。
- 终端相关的默认值（键位等）不写死，走环境变量。
- 重要变更先展示待审；tag / publish 须用户明确确认，不要随手打 tag。
- 提交前该包的 typecheck / test 全绿；新纯函数配用例。
- 零运行时 npm 依赖：只许 `node:` 内置、`typebox`（如用）与宿主包；有 `check:arch` 的包
  提交前手动跑（pre-commit 只跑隐私门禁，不跑架构检查）。
- 代码注释、UI 文案、提交信息英文在前；交流用中文。
- 提交信息：EN subject + EN body，空行后接 ZH 正文（ZH 是忠实翻译，不是摘要）；一批逻辑改动一个 commit；用 `git commit -F`。
- 不写本机绝对路径、用户名、token；
- README.md 与 docs/README.zh-CN.md 同步改。

## 发版

- 只给非 private 包打 tag：`<包目录>@vX.Y.Z` 触发 OIDC 发布；首次发版前在 `~/.pi/agent/push-publish.json` 登记。
- npm 版本可见有延迟，workflow 成功 ≠ 立即可查。

## 验证

- 根目录 `npm run check`（typecheck + 全部包测试）；CI 只跑快速子集，见 `.github/workflows/ci.yml`。
- 插件专属验证步骤见对应 skill。
