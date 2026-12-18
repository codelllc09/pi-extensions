[English](../README.md) · **简体中文**

# pi-audio-input

在 Pi 终端编辑器里录音或导入音频，试听、校对后再发送。

## 启动

需要 Linux 和 PipeWire（`pw-record`、`pw-play`）。导入非 16 kHz 单声道 PCM16 WAV 时需要 FFmpeg。备好 uv、curl、tar 和 bzip2，在仓库根目录运行

```sh
bash packages/pi-audio-input/backend/setup.sh
pi -e ./packages/pi-audio-input/index.ts
```

安装脚本下载[中文 Zipformer Small CTC INT8 模型](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/small-online-models.html)，创建独立 Python 环境。转写离线、单线程运行，每段完成后进程退出。英文术语可能显示为 `[听不清]`，也可能误识别。

## 使用

- **Alt+M** 开始或停止录音。录音时，编辑器上方显示实时波形和时长。**Esc** 取消。录完后草稿里出现 `[audio1]` 等标签。
- 录音中点击波形或 **↻** 可循环切换样式，不中断录音。选择在当前会话内生效。
- 点击编辑器上方的 **▶** 播放或停止。**Alt+A** 管理附件，可试听、转写、修改文字、移除或添加文件。
- 草稿里没有音频时，**Alt+A** 直接询问文件路径。也可在空编辑器里提交 `/audio <路径>`。
- **Enter** 将标签展开为本地路径和已有转写。转写中或失败时保留草稿，可用 Alt+A 重试、编辑或选择 **Use path only** 只发送路径。

每段转写用独立的 `text` 代码块发送给 Agent。前后的 HTML 注释标明转写来源、是否经用户修改或手工录入，并提醒 Agent 核实存疑之处。路径和手打的消息留在块外。

## 隐私

默认在本地离线转写，失败时不会自动切换到云端。提交后，Pi 会把本地路径和转写文字发给所选 Agent，它可能使用远程模型。

自定义的 `PI_AUDIO_INPUT_COMMAND` 可能上传音频。`auto` 会在停止录音或添加文件时立即调用它，无需按回车。若希望逐段决定是否上传，设为 `PI_AUDIO_INPUT_MODE=manual`，再用 **Alt+A → Transcribe** 选择要转写的片段。

已发送的录音保存在 Pi 的 Agent 目录下的 `audio-input/`，未发送的录音在会话正常关闭时清理。导入的原文件保留在原处。

## 设置

| 环境变量 | 取值 |
|---|---|
| `PI_AUDIO_INPUT_MODE` | `auto`（默认自动）、`manual`（Alt+A 手动转写）、`off`（只发路径） |
| `PI_AUDIO_INPUT_KEY`、`PI_AUDIO_INPUT_MANAGE_KEY` | Pi 键名，默认 `alt+m` 和 `alt+a` |
| `PI_AUDIO_INPUT_WAVEFORM` | 居中样式 `dots`（默认点阵）、`dense`（密点）、`lines`（细线）、`bold`（粗线），单行样式 `bars`（柱状）、`mini`（微型点阵） |
| `PI_AUDIO_INPUT_DIR` | 录音保存目录 |
| `PI_AUDIO_INPUT_COMMAND` | 自定义可执行文件名或路径，不带参数 |
| `PI_AUDIO_INPUT_TRANSCRIBER` | 自定义后端的公开名称，会发给 Agent。限单行、最多 80 个字符，不能含控制字符、`<`、`>` 或 `--`。留空时用通用名称。 |

自定义后端或 `off` 可跳过安装脚本。后端接收一个 WAV 绝对路径（16 kHz 单声道 PCM16），在 120 秒内向标准输出写入最多 128 KiB 的 UTF-8 文本，以 0 退出。插件直接启动程序，如需额外参数请用包装脚本。
