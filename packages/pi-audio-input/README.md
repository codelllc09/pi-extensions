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

Pi sends the path and transcript as text to the selected agent. Audio bytes stay local with the built-in backend. Submitted recordings stay under Pi's agent directory in `audio-input/`. Unsubmitted recordings are removed on normal session close. Imported originals stay in place.

## Settings

| Environment variable | Value |
|---|---|
| `PI_AUDIO_INPUT_MODE` | `auto` (default), `manual` (transcribe via Alt+A), `off` (paths only) |
| `PI_AUDIO_INPUT_KEY`, `PI_AUDIO_INPUT_MANAGE_KEY` | Pi key IDs, default `alt+m` and `alt+a` |
| `PI_AUDIO_INPUT_WAVEFORM` | Centered `dots` (default), `dense`, `lines`, `bold`, or single-row `bars` and `mini` |
| `PI_AUDIO_INPUT_DIR` | Recording directory |
| `PI_AUDIO_INPUT_COMMAND` | Custom executable name or path, without arguments |

Skip setup for a custom backend or `off`. The executable receives one absolute WAV path (16 kHz mono PCM16) and must print UTF-8 text to stdout and exit 0 within 120 seconds. Output limit is 128 KiB. Use a wrapper for extra arguments. No shell is invoked.
