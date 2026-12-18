**English** · [简体中文](docs/README.zh-CN.md)

# pi-audio-input

Record or attach audio in the Pi terminal editor. Listen and correct the transcript before sending.

## Start

Linux with PipeWire (`pw-record`, `pw-play`). FFmpeg converts imports that aren't 16 kHz mono PCM16 WAV. From the repository root, with uv, curl, tar and bzip2 installed, run

```sh
bash packages/pi-audio-input/backend/setup.sh
pi -e ./packages/pi-audio-input/index.ts
```

Setup downloads the [Chinese Zipformer Small CTC INT8 model](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/small-online-models.html) and creates a local Python environment. Inference runs offline on one CPU thread. The worker exits after each clip. English terms may appear as `[听不清]` or be misrecognized.

## Use

- **Alt+M** starts or stops recording. The waveform and elapsed time appear above the editor. **Esc** cancels. A label such as `[audio1]` appears in the draft.
- Click the waveform or **↻** while recording to cycle styles for this session. Recording continues uninterrupted.
- Click **▶** above the editor to play or stop. **Alt+A** opens the attachment menu for playback, transcription, editing, removal or adding files.
- **Alt+A** without a label prompts for a file. You can also submit `/audio <path>` from an empty editor.
- **Enter** expands each label into the local path and available transcript. If transcription is pending or failed, Pi restores the draft. Retry, edit or choose **Use path only** via Alt+A.

Each transcript goes to the agent in a separate `text` code block. Surrounding HTML comments identify the recognizer, note any user edits or manual entry, and ask the agent to verify uncertain details. The path and your typed message stay outside the block.

## Privacy

The default recognizer runs offline. A failure never triggers a cloud fallback. When you submit, Pi sends the local path and transcript as text to your chosen agent, which may use a remote model.

A custom `PI_AUDIO_INPUT_COMMAND` can upload audio. With `auto`, it runs as soon as you stop recording or attach a file, before you press Enter. For per-clip control, set `PI_AUDIO_INPUT_MODE=manual` and choose **Alt+A → Transcribe** for each clip you want to share.

Submitted recordings stay under Pi's agent directory in `audio-input/`. Unsubmitted recordings are removed on normal session close. Imported originals stay in place.

## Settings

| Environment variable | Value |
|---|---|
| `PI_AUDIO_INPUT_MODE` | `auto` (default), `manual` (transcribe via Alt+A), `off` (paths only) |
| `PI_AUDIO_INPUT_KEY`, `PI_AUDIO_INPUT_MANAGE_KEY` | Pi key IDs, default `alt+m` and `alt+a` |
| `PI_AUDIO_INPUT_WAVEFORM` | Centered `dots` (default), `dense`, `lines`, `bold`, or single-row `bars` and `mini` |
| `PI_AUDIO_INPUT_DIR` | Recording directory |
| `PI_AUDIO_INPUT_COMMAND` | Custom executable name or path, without arguments |
| `PI_AUDIO_INPUT_TRANSCRIBER` | Optional public name for the custom backend, sent to the agent. Use one line of up to 80 characters without control characters, `<`, `>` or `--`. Defaults to a generic label. |

Skip setup for a custom backend or `off`. The executable receives one absolute WAV path (16 kHz mono PCM16) and must print UTF-8 text to stdout and exit 0 within 120 seconds. Output limit is 128 KiB. Use a wrapper for extra arguments. No shell is invoked.
