---
name: pi-transcribe
description: 仅当任务提到 pi-transcribe 插件时读取（修改、排查、测试、发版都算）；其他情况不要加载。
---

# pi-transcribe — 插件专属须知

已停止维护，保留源码供手动安装和回退。批量安装（含 `--checkout`）跳过此包。

## 契约

- 工具 `transcribe`：语音 → 带时间戳文字，逐字测量。无 VLM、无云 ASR、不做语义判断或纠错——字幕质量抽查、纠错都是调用方的职责。
- 字幕车道与 URL 音频下载需要网络（yt-dlp）；ASR 本身本地跑。
- 无语音是正常结果：VAD 判零 → `noSpeech` + 空 segments，exit 0，不加载 SenseVoice，不重试其他引擎；输出指引调用方改走视觉（抽帧 + `read` / 视频分析工具）。
- SenseVoice 无原生时间戳 → fsmn-vad 毫秒边界 + 强制拆分（> `maxSegS`）+ 间隙合并（< `gapMs`）+ 批量转写 + 缝合；时间戳必须存在且单调（测试断言）。已验证，勿改参数不回归。
- 引擎无全胜者：纯中文 sensevoice（快、自带标点/ITN）；中英混说技术内容 whisper（英文术语保留好）。配置可切，fixture 双引擎对照判分。
- 媒体域只有音频轨；抽帧/看图不属于本工具。
- 本地源写 `<source>.transcript.md` 工件，渲染只给前 50 段；URL 无工件，12k 字符截断。
- CPU 代价写进工具描述：长媒体先报 duration×RTF 估时。

## 宿主 API 备忘（实测）

- `execute(toolCallId, params, signal, onUpdate, ctx)`；`signal` / `onUpdate` 可能 undefined；会话 id 用 `ctx.sessionManager.getSessionId()`。
- typebox 从 `"typebox"` 导入；枚举用 `Type.String()` + 运行时白名单。
- 配置 `~/.pi/agent/pi-transcribe.json`（回退 `pi-hear.json`），`session_start` 重读，改配置免重启。

## 模块纪律

- 零运行时 npm 依赖（根 `AGENTS.md`）；`check:arch` 手动跑，pre-commit 只做隐私检查。
- `transcribe.py` 是进程边界：改 CLI 参数或输出 JSON，必须同步 `transcribe.ts` 与 `tests/test-transcribe.py`，跑 `npm run test`。
- 测试即接口文档：契约在 `tests/test-transcribe.py` 与 `tests/fixtures/`。

## 验证

1. 静态：`npm run check`（esbuild + py_compile）、`npm run check:arch`。
2. 冒烟：`npm test`（90s fixture 真跑 SenseVoice；断言段落数、时间戳单调、RTF<0.5、时长、subtitle 回退）。
3. 行为比对（仅改转写核心时）：重跑 ASR，内容词标记（review、今天）不消失、时间戳偏移 <1s；`review-90s.wav.transcript.md` 基线只在本机存在，不提交。
4. 分析器 python 用配置的 `pythonPath` venv（装 `scripts/requirements.txt` + CPU torch）；勿用系统 python 替代。
5. 真机：`pi -e packages/pi-transcribe`，或安装后 `/reload`。
