[English](../README.md) · **简体中文**

# pi-audio-input

在 Pi 终端编辑器里录音或导入音频，试听、校对后再发送。

## 启动

- Linux 需要 PipeWire（`pw-record`、`pw-play`）。
- Windows 需要将支持 DirectShow 的 `ffmpeg` 和 `ffplay` 加入 PATH。保存设置和录音需要 Windows PowerShell 和支持访问控制的文件系统（如 NTFS）。若有多个麦克风，运行 `ffmpeg -hide_banner -list_devices true -f dshow -i dummy`，将 `PI_AUDIO_INPUT_DEVICE` 设为要用的音频设备名。

导入非 16 kHz 单声道 PCM16 WAV 时需要 FFmpeg。Linux 保存设置需要 `flock`。离线转写需备好 uv 和 curl，在仓库根目录运行

```sh
uv run --managed-python packages/pi-audio-input/backend/setup.py
pi -e ./packages/pi-audio-input/index.ts
```

Linux 也可用 `bash packages/pi-audio-input/backend/setup.sh`。安装脚本下载中英双语 [Paraformer Small INT8](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-paraformer/paraformer-models.html#csukuangfj-sherpa-onnx-paraformer-zh-small-2024-03-09-chinese-english) 和降噪模型 [DPDFNet-8](https://k2-fsa.github.io/sherpa/onnx/speech-enhancement/dpdfnet.html)。重新运行可补装缺少的模型。各进程离线、单线程运行，每段完成后退出。

可用以下命令加装多语种 Whisper Small。脚本链接到 Hugging Face 缓存，只下载缺少的文件。Pi 转写时不会下载权重。

```sh
uv run --managed-python packages/pi-audio-input/backend/setup.py --whisper-small
```

自动转写时，DPDFNet-8 在本地边录边降噪，停录并处理完尾帧后才开始转写或上传。手动转写、重试或其他会话占用实时降噪进程时，使用完整录音降噪。试听和提交的路径保留原声。导入文件跳过降噪。降噪失败时停止转写，不上传原声。

## 使用

- 按 **Alt+C** 开始录音，草稿里立即出现 `[audio1]` 等标签。再按一次停录，按 **Esc** 取消，按 **Enter** 停录并提交。
- `auto` 模式下，本地 Paraformer 每 0.8 秒在波形旁预览最近 4 秒的语音。字幕可能变化，不写入草稿或提示词。停录后由所选 ASR 转写完整录音。本地模型未安装或繁忙时跳过预览。
- 录音中点击波形或 **↻** 可循环切换样式，不中断录音。选择在当前会话内生效。
- 点击编辑器上方的 **▶** 播放或停止。**Alt+A** 管理附件，可试听、转写、修改文字、移除或添加文件。
- 转写完成后，按 **Alt+A** 选中附件，可查看总等待时间、降噪收尾耗时和识别耗时（含上传）。耗时不会发给 Agent。
- 显示 **Transcribing…** 时，**Alt+A** 也可管理仍在等待的附件，可直接选 **Use path only** 或 **Remove**。
- 草稿里没有音频时，**Alt+A** 直接询问文件路径。也可在空编辑器里提交 `/audio <路径>`。
- 按 **Enter** 立即清空输入框。上方显示 **Transcribing…** 时可以继续写下一条。当前消息里的音频全部转写完成后，Pi 自动发送原消息、路径和转写。
- 转写缺失或失败时不发送。已开始写下一条时，可从输入历史找回原消息。按 **Alt+A** 可转写、重试、编辑，或选 **Use path only** 只发送路径。`manual` 模式下请先手动启动转写。

每段转写用独立的 `text` 代码块发送给 Agent。HTML 注释标明起止位置、转写来源及人工修改或录入情况。路径和手打的消息留在块外。

## 选择转写模型

输入 `/asr` 搜索提供商和模型。**Enter** 仅切换当前会话，**Ctrl+S** 将默认选择保存到 `audio-input.jsonc`，**Esc** 取消。按键跟随 Pi 的模型选择器。✓ 标记当前模型，★ 标记默认模型。

绿色表示所需凭据已配置。红色表示凭据不全，不能选用或保存。点击红色项或按 Enter 确认时，箭头变成红色 ✗，移到其他行后恢复。列表只检查本地配置，不联网验权。离线模型和自定义命令保持原色。

![显示已配置与缺失凭据的 /asr 选择器](./images/asr-picker.png)

- `/asr local` 切回初始默认模型 `local/paraformer-small`。
- `/asr local/whisper-small` 选择离线 Whisper Small。缺少模型时显示安装命令。要手动设为默认，填写 `"provider": "local", "model": "whisper-small"`。
- `/asr deepseek` 切到 DeepSeek。名称不完整或有多个匹配时打开筛选列表，也可用 `/asr 提供商/模型` 精确选择。
- `/asr minimax-cn` 选国内站。Pi 仅配置国内站密钥时，`/asr minimax` 会打开区域选择器。`/asr minimax/asr-1.0` 选国际站。
- 切换只影响之后发起的转写。在线服务默认手动上传，附件旁会显示快捷键及上传目标。设置了 `PI_AUDIO_INPUT_COMMAND` 时只能临时切换。

## 麦克风自测（仅仓库）

装好本地模型和 FFmpeg 后，在仓库根目录运行 `npm run check:mic -w pi-audio-input`。先正常、再小声朗读同一句话。每轮按 **Enter** 开始录音，持续 10 秒。**Ctrl+C** 取消。

自测比较原声、增益 +12 dB、100 Hz 陷波及两者叠加的转写与参考句相差多少个字，越少越好。全程离线，只显示分数，每轮结束后清理临时录音。**Alt+C** 不变。

## 可选的在线转写

需要覆写时，将[模板](../audio-input.jsonc)复制到 `~/.pi/agent/audio-input.jsonc`（或 `$PI_CODING_AGENT_DIR/audio-input.jsonc`）。只选一个 `provider`，留空 `PI_AUDIO_INPUT_COMMAND`，重载 Pi。复用 Pi 的 DeepSeek 密钥时，整个文件只需写

```json
{ "provider": "deepseek" }
```

按 **Alt+A → [audio1] → Transcribe** 上传。删除 `provider` 和 `model` 并重载即可恢复 Paraformer。只填写 `providers` 不会开启上传。

- 省略 `apiKey` 时复用 Pi 同名 API Key，包括 `deepseek`、`minimax-cn`、`zai-coding-cn` 和四种 Qwen Token Plan。转写权限和费用取决于区域及套餐。
- 插件不会把 OAuth 登录令牌发给转写接口。通过 ChatGPT 登录 Pi 时，另设 `OPENAI_API_KEY` 或 `providers.openai.apiKey` 即可使用 `openai` 转写。
- Cloudflare Whisper 误判普通话时，可在 `providers.cloudflare-workers-ai` 下加 `"language": "zh"`。省略时自动检测。
- 可在 `providers` 中单独覆写，例如 `"deepseek": { "apiKey": "$MY_ASR_KEY" }`。支持明文、`$VAR` 和 `${VAR}`，用 `$$` 和 `$!` 表示字面量 `$` 和 `!`。变量缺失时停止请求。插件不执行该文件里的命令。明文密钥只放在私人配置中。
- Azure Speech、Google Cloud Speech、按量付费的 `qwen`、豆包、讯飞、腾讯、百度和阶跃星辰使用独立凭据。附加字段见模板。
- 接入兼容服务时，将 `api` 设为 `openai-transcriptions`，填写 HTTPS `baseUrl` 和 `models`。复用 Pi 凭据需提供商 ID 相同且地址同源，否则需指定 `apiKey`。

录音和本地处理不限时。在线转写按模型时长或 WAV 大小上限自动分片，可在提供商或模型上声明 `maxAudioSeconds` 和 `maxAudioBytes`。默认用列表首个模型，可用 `model` 指定其他 ID。

同一条录音最多并发上传 3 片，结果按录音顺序合并。`audio-input.jsonc` 顶层的 `maxConcurrentChunks` 可填 1、2 或 3，默认 3，填 1 即串行。不同录音之间及本地转写仍然串行。

任一片失败即取消其余请求并丢弃部分结果，不自动重传。**Retry** 从头重试。收到 HTTP 429 后，当前会话对该提供商改用串行请求。

## 隐私

默认在本地离线转写，失败时不会自动切换到云端。提交后，Pi 会把本地路径和转写文字发给所选 Agent，它可能使用远程模型。

在线服务默认 `manual`，逐段手动转写。**设为 `auto` 后，停止录音或添加文件就会上传，无需按回车。** 自定义命令也可能上传音频。内置在线服务只接收规范化后的音频，不含本地文件名和 WAV 附加信息。

已发送的录音保存在 Pi 的 Agent 目录下的 `audio-input/`，未发送的录音在会话正常关闭时清理。导入的原文件保留在原处。

## 设置

JSONC 文件也可以设置 `mode`、`preview`、`denoise` 和 `waveform`。环境变量优先。

| 环境变量 | 取值 |
|---|---|
| `PI_AUDIO_INPUT_MODE` | `auto`（本地和自定义命令默认）、`manual`（Alt+A 手动转写，在线默认）、`off`（只发路径） |
| `PI_AUDIO_INPUT_PREVIEW` | `auto`（默认，自动转写模式下显示本地录音字幕）或 `off`（关闭字幕） |
| `PI_AUDIO_INPUT_DENOISE` | `auto`（默认，已安装时使用 DPDFNet-8）、`on`（要求降噪）、`off`（使用原声） |
| `PI_AUDIO_INPUT_KEY`、`PI_AUDIO_INPUT_MANAGE_KEY` | Pi 键名，默认 `alt+c` 和 `alt+a` |
| `PI_AUDIO_INPUT_WAVEFORM` | 居中样式 `dots`（默认点阵）、`dense`（密点）、`lines`（细线）、`bold`（粗线），单行样式 `bars`（柱状）、`mini`（微型点阵） |
| `PI_AUDIO_INPUT_DEVICE` | Windows DirectShow 麦克风名称。只有一个输入设备时自动选用。 |
| `PI_AUDIO_INPUT_DIR` | 录音保存目录 |
| `PI_AUDIO_INPUT_COMMAND` | 自定义可执行文件名或路径，不带参数 |
| `PI_AUDIO_INPUT_TRANSCRIBER` | 自定义后端的公开名称，会发给 Agent。限单行、最多 80 个字符，不能含控制字符、`<`、`>` 或 `--`。留空时用通用名称。 |

自定义后端或 `off` 可跳过安装脚本。后端接收一个 WAV 绝对路径（16 kHz 单声道 PCM16），向标准输出写入最多 128 KiB 的 UTF-8 文本，以 0 退出。插件直接启动程序，如需额外参数请用包装脚本。
