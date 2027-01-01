**English** · [简体中文](docs/README.zh-CN.md)

# pi-audio-input

Record or attach audio in the Pi terminal editor. Listen and correct the transcript before sending.

## Start

- Linux requires PipeWire (`pw-record`, `pw-play`).
- Windows requires `ffmpeg` with DirectShow and `ffplay` on PATH. Saving settings and recordings needs Windows PowerShell and a file system with access controls such as NTFS. For multiple microphones, run `ffmpeg -hide_banner -list_devices true -f dshow -i dummy` and set `PI_AUDIO_INPUT_DEVICE` to the desired audio device name.

FFmpeg converts imports that aren't 16 kHz mono PCM16 WAV. Linux uses `flock` for saving settings. For offline recognition, install uv and curl, then run from the repository root

```sh
uv run --managed-python packages/pi-audio-input/backend/setup.py
pi -e ./packages/pi-audio-input/index.ts
```

The existing `bash packages/pi-audio-input/backend/setup.sh` command also works on Linux. Setup installs [Paraformer Small INT8](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-paraformer/paraformer-models.html#csukuangfj-sherpa-onnx-paraformer-zh-small-2024-03-09-chinese-english) for Chinese and English and [DPDFNet-8](https://k2-fsa.github.io/sherpa/onnx/speech-enhancement/dpdfnet.html) for noise suppression. Rerun setup to add missing weights. Each worker runs offline on one CPU thread and exits after each clip.

To add multilingual Whisper Small, run the command below. Setup links to the Hugging Face cache and downloads missing files. Pi never downloads weights during transcription.

```sh
uv run --managed-python packages/pi-audio-input/backend/setup.py --whisper-small
```

With automatic transcription, DPDFNet-8 processes the microphone locally while you record. Final transcription and any upload wait for stop and the final samples. Manual transcription, retries and overlapping recordings that cannot start a live worker use the finished WAV. Playback and submitted paths keep the original. Imports skip denoising. If denoising fails, transcription stops before any upload.

## Use

- **Alt+C** starts recording and inserts a label such as `[audio1]`. Press it again to stop, **Esc** to cancel or **Enter** to stop and submit.
- In `auto` mode, local Paraformer previews the last four seconds beside the waveform every 0.8 seconds. Captions may change and never enter the draft or prompt. The selected ASR processes the full recording after stop. Preview is skipped if the local worker is missing or busy.
- Click the waveform or **↻** while recording to cycle styles for this session. Recording continues uninterrupted.
- Click **▶** above the editor to play or stop. **Alt+A** opens the attachment menu for playback, transcription, editing, removal or adding files.
- After transcription, select the clip under **Alt+A** for total wait time, remaining denoising time and ASR time (including any upload). Timings stay out of the prompt.
- While **Transcribing…** is visible, **Alt+A** also manages the waiting clip, so you can choose **Use path only** or **Remove** without waiting.
- **Alt+A** without a label prompts for a file. You can also submit `/audio <path>` from an empty editor.
- **Enter** clears the editor immediately. While **Transcribing…** is visible above it you can type the next message. Pi sends the original message with paths and transcripts once all its clips are ready.
- A missing or failed transcript blocks sending. Recover the draft from editor history if you have started typing again. Use **Alt+A** to transcribe, retry, edit or explicitly choose **Use path only**. In `manual` mode, start transcription before submitting.

Each transcript goes to the agent in a separate `text` code block. HTML comments mark its boundaries and identify the recognizer, user edits or manual entry. The path and your typed message stay outside the block.

## Choose a speech model

Run `/asr` to search providers and models. **Enter** selects for this session, **Ctrl+S** saves the default in `audio-input.jsonc`, and **Esc** cancels. The picker uses Pi's model keybindings. ✓ marks the current model and ★ the default.

Green means the required credentials are configured. Red entries cannot be selected or saved. Clicking a red entry or pressing Enter on it shows a red ✗ until you move to another row. The picker checks local settings only. Offline and custom commands stay uncolored.

![The /asr picker showing configured and missing providers](./docs/images/asr-picker.png)

- `/asr local` selects `local/paraformer-small`, the initial default.
- `/asr local/whisper-small` selects offline Whisper Small. The picker shows the setup command if it is missing. To save it manually, set `"provider": "local", "model": "whisper-small"`.
- `/asr deepseek` switches to DeepSeek. Ambiguous or partial names open the filtered list. Use `/asr provider/model` for an exact match.
- Use `/asr minimax-cn` for China. If only the China key is configured in Pi, `/asr minimax` opens the region picker. `/asr minimax/asr-1.0` selects the international service.
- Selection affects future transcriptions only. Cloud services default to manual upload. The attachment shows the shortcut and destination. With `PI_AUDIO_INPUT_COMMAND` set, switching is session-only.

## Microphone check (repository only)

With the local model and FFmpeg installed, run `npm run check:mic -w pi-audio-input` from the repository root. Press **Enter** before each 10-second recording. Read the same sentence at normal volume, then softly. **Ctrl+C** cancels.

Compare character edits against the prompt for the original, +12 dB gain, a 100 Hz notch and both together. Lower is better. The check runs offline, prints scores only and removes temporary audio after each round. **Alt+C** stays unchanged.

## Optional online transcription

For overrides, copy the [template](audio-input.jsonc) to `~/.pi/agent/audio-input.jsonc` (or `$PI_CODING_AGENT_DIR/audio-input.jsonc`). Select one `provider`, leave `PI_AUDIO_INPUT_COMMAND` unset and reload Pi. For example, to reuse Pi's DeepSeek key the entire file can be

```json
{ "provider": "deepseek" }
```

Use **Alt+A → [audio1] → Transcribe** to upload. Remove `provider` and `model` and reload to restore Paraformer. Listing `providers` alone never enables uploads.

- Omit `apiKey` to reuse Pi's matching API key, including `deepseek`, `minimax-cn`, `zai-coding-cn` and the four Qwen Token Plan IDs. Speech access and billing depend on your region and plan.
- OAuth logins are never forwarded to speech APIs. To use `openai` while signed in with ChatGPT, set `OPENAI_API_KEY` or `providers.openai.apiKey`.
- If Cloudflare Whisper misidentifies Mandarin, set `"language": "zh"` under `providers.cloudflare-workers-ai`. Omit it for automatic detection.
- To override Pi, set `"deepseek": { "apiKey": "$MY_ASR_KEY" }` in `providers`. Use a literal, `$VAR` or `${VAR}`. Escape `$` and `!` as `$$` and `$!`. Missing variables stop the request. The plugin never executes commands from this file. Keep literal keys private.
- Azure Speech, Google Cloud Speech, pay-as-you-go `qwen`, Doubao, iFlytek, Tencent, Baidu and StepFun use separate credentials. See the template for additional fields.
- For an OpenAI-compatible service, set `api` to `openai-transcriptions`, specify an HTTPS `baseUrl` and list `models`. Sharing requires a matching Pi provider ID and URL origin. Otherwise supply `apiKey`.

Recording and local processing have no time limit. Online requests split automatically at the model's duration or WAV size limit. Use `maxAudioSeconds` and `maxAudioBytes` on a provider or model to declare limits. The first listed model is used unless `model` selects another ID.

Up to three chunks of one recording upload concurrently. Results follow audio order. Set `maxConcurrentChunks` at the top level of `audio-input.jsonc` to 1, 2 or 3 (default 3). Use 1 for serial requests. Separate clips and local recognition stay serial.

On failure the plugin cancels outstanding requests and discards partial text. **Retry** starts from the beginning. After HTTP 429, that provider uses one request at a time for the rest of the session. The plugin never retries automatically.

## Privacy

The default recognizer runs offline. A failure never triggers a cloud fallback. When you submit, Pi sends the local path and transcript as text to your chosen agent, which may use a remote model.

Online services default to `manual`. **With `auto`, uploads start when you stop recording or attach a file, before Enter.** A custom command may also upload audio. Built-in services receive normalized audio without the local filename or WAV metadata.

Submitted recordings stay under Pi's agent directory in `audio-input/`. Unsubmitted recordings are removed on normal session close. Imported originals stay in place.

## Settings

The JSONC file also accepts `mode`, `preview`, `denoise` and `waveform`. Environment variables take precedence.

| Environment variable | Value |
|---|---|
| `PI_AUDIO_INPUT_MODE` | `auto` (default for local and custom commands), `manual` (Alt+A, default online), `off` (paths only) |
| `PI_AUDIO_INPUT_PREVIEW` | `auto` (default, local microphone captions in automatic mode) or `off` |
| `PI_AUDIO_INPUT_DENOISE` | `auto` (default, use DPDFNet-8 if installed), `on` (require it), `off` (original recording) |
| `PI_AUDIO_INPUT_KEY`, `PI_AUDIO_INPUT_MANAGE_KEY` | Pi key IDs, default `alt+c` and `alt+a` |
| `PI_AUDIO_INPUT_WAVEFORM` | Centered `dots` (default), `dense`, `lines`, `bold`, or single-row `bars` and `mini` |
| `PI_AUDIO_INPUT_DEVICE` | Windows DirectShow microphone name. A single input is selected automatically. |
| `PI_AUDIO_INPUT_DIR` | Recording directory |
| `PI_AUDIO_INPUT_COMMAND` | Custom executable name or path, without arguments |
| `PI_AUDIO_INPUT_TRANSCRIBER` | Optional public name for the custom backend, sent to the agent. Use one line of up to 80 characters without control characters, `<`, `>` or `--`. Defaults to a generic label. |

Skip setup for a custom backend or `off`. The executable receives one absolute WAV path (16 kHz mono PCM16) and must print UTF-8 text to stdout and exit 0. Output limit is 128 KiB. Use a wrapper for extra arguments. No shell is invoked.
