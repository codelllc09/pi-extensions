[English](../README.md) · **简体中文**

# pi-transcribe

> **已停止维护。** 仓库的批量安装脚本会跳过此包，仍可[单独安装](#安装)。

一个 `transcribe()` 工具（npm 包名 `pi-transcribe`）：把音频或视频里的语音——
演讲、对话、媒体 URL——转成带时间戳的文字。两条车道，路由权在调用方模型
手里。不做云 ASR、不做 VLM：平台字幕与 URL 音频需要网络，ASR 在本地跑。
无语音的视频不在范围内（返回 `NO SPEECH DETECTED`，不会描述画面）。

由 `pi-hear` 改名而来（旧包已在 npm 弃用）；配置文件同步改名，见「安装」。

```
transcribe(source)                 source = URL → 先取平台 AI 字幕（秒回，
                                        质量未验——由模型判断）；
                                 source = 本地文件 → 直接本地 ASR
transcribe(source, mode="asr")     ffmpeg → 16k 单声道 → 引擎，强制带时间戳
transcribe(source, mode="subtitle") 强制走字幕车道（仅 URL）
```

## 车道

| 车道 | 引擎 | 代价 | 说明 |
|---|---|---|---|
| subtitle | yt-dlp 字幕 | 秒级（走网络） | 需要可用的 `yt-dlp`（`yt-dlp --version` 自检）：装坏了会表现为「没有字幕」。B站 AI 字幕（`ai-zh`）需登录 cookies，挂在**普通字幕**旗（`--write-subs`）下；两个字幕旗全开，YouTube 式自动字幕也通吃。质量未验——调用方模型先读前 ~200 字再信 |
| asr（默认引擎） | SenseVoiceSmall + fsmn-vad 缝合 | RTF 0.035–0.12 @ 4 线程，CPU（常见 0.04–0.07） | zh/yue/en/ja/ko；自带标点 + ITN；**无原生时间戳 → VAD 缝合**（已验证） |
| asr（engine=whisper） | faster-whisper（按需安装） | RTF ≈0.1（small/int8，实测） | 原生时间戳；英文术语保留更好 |

引擎取舍（fixture 对照判分）：纯中文 → sensevoice；中英混说技术内容 →
whisper（"CodeReview" 在 sensevoice 下变成 "coded review"）。没有全胜者，
配置可切。

## 安装

```bash
# 1) 分析器依赖——装进 Python venv（torch 单列：PyPI 的 linux 默认捆绑
#    几个 G 用不到的 CUDA，必须走 CPU 源）
uv pip install -p ~/.virtualenvs/main/bin/python -r scripts/requirements.txt
uv pip install -p ~/.virtualenvs/main/bin/python "torch==2.9.1" \
    --index-url https://download.pytorch.org/whl/cpu

# 2) 扩展本体
pi install npm:pi-transcribe
```

（`scripts/requirements.txt` 随 npm 包发布在 `transcribe.ts` 旁边；第 1 步在仓库
目录或已安装的包目录里跑都行。）

或试运行一次（不写入配置），在本仓库克隆目录下执行：

```bash
pi -e ./packages/pi-transcribe
```

系统依赖（非 pip）：`ffmpeg`/`ffprobe`、`yt-dlp`。

配置 `~/.pi/agent/pi-transcribe.json`（全部键可选；新文件不存在时回退读旧名 `pi-hear.json`）：

```jsonc
{
  "engine": "sensevoice",
  "whisperModel": "small",
  "device": "cpu",          // "cuda" 把 ASR 放上 GPU，VAD 留在 CPU
  "threads": 4,
  "language": "zh",
  "gapMs": 800,             // VAD 缝合：间隙小于此值的相邻段合并
  "maxSegS": 30,            // VAD 缝合：超此时长的段强制拆分
  "pythonPath": "~/.virtualenvs/main/bin/python",
  "cookiesFile": "~/secrets/bilibili-cookies.txt",  // 会员源需要
  "proxy": "http://127.0.0.1:7897"                   // 透传给 yt-dlp
}
```

## 设计

- 纯测量工具：逐字保留转写，不做语义判断——字幕质量抽查是调用方模型的
  职责，纠错属于下游流水线。
- SenseVoice 无原生时间戳 → 毫秒级 VAD 边界 + 强制拆分（> `maxSegS`）+
  间隙合并（< `gapMs`）+ 批量转写 + 缝合。时间戳必须存在且单调（测试断言）。
- ASR 吃 CPU：4 线程下每小时音频约 2–7 分钟——工具描述要求模型在长
  媒体转写前先向用户报出 duration×RTF 估时。
- 本地源会写 `<source>.transcript.md` 工件，工具只渲染前 50 段预览；URL
  无工件，按 12k 字符截断。批量/生产任务请走批量流水线，别用这个交互工具。
- 无语音媒体（无解说的屏摄演示、纯音乐）是正常结果而非错误：
  `NO SPEECH DETECTED` + 空 segments、exit 0——调用方模型应改走视觉路径，
  不要重试。sensevoice 车道下根本不会加载 SenseVoice（VAD 单独判零，快速返回）。
- 画面抽取不在范围内——`ffmpeg` 抽帧 + `read`（图片附件），或视频分析工具
  （pi-web-access 的 `fetch_content`）组合去做。

跨引擎 fixture 验证（仓库内 `tests/fixtures/MANIFEST.md`，不随 npm 包发布）。

## 许可证

MIT — 见 [LICENSE](../LICENSE)。
