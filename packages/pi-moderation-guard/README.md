**English** · [简体中文](docs/README.zh-CN.md)

# pi-moderation-guard

Keep a Pi conversation going when provider content moderation or stream interruptions break a task.

## What it does

- **Sensitive images (always on):** catches errors like `input new_sensitive, messages[N]'s content[M] image is sensitive`. The image is replaced in future model requests with a text placeholder, the failed assistant attempt is omitted from model context, a persistent notice names the raw provider id and model name, and the conversation continues automatically. Raw session history, the UI transcript, exports and the local image stay unchanged, so you can still view the original image.
- **Response interruptions (opt-in):** when a response ends with a provider moderation, refusal, stream-cut, socket, timeout or provider 429/5xx error after Pi's own retries (for example `Stream ended without finish_reason`, `content_filter`, `sensitive`, `Anthropic stream ended before message_stop`), the failed attempt is omitted, the session switches to the next configured fallback model (thinking level unchanged), a persistent notice names both raw provider/model ids, and the conversation continues automatically.
- **Compaction:** when fallback models are configured and the current model cannot produce a compaction summary, compaction retries with the next model in the same chain and notifies when a fallback model was used.
- Aborting a run is never treated as a moderation failure. Automatic recovery is bounded per session/chain.

## Fallback models (disabled by default)

No fallback is configured by default. Leave the environment variable unset and the extension behaves exactly like the image-only version: response interruptions stop as before. The variable is read when needed, so it must be set before starting Pi.

Set `PI_MODERATION_FALLBACK_MODELS` to a comma-separated, ordered list of `provider/modelId` entries using the raw ids Pi shows in `/model`:

```bash
export PI_MODERATION_FALLBACK_MODELS="minimax-cn/DeepSeek-Flash,openrouter/z-ai/glm-5.4"
pi
```

PowerShell:

```powershell
$env:PI_MODERATION_FALLBACK_MODELS = "minimax-cn/DeepSeek-Flash,openrouter/z-ai/glm-5.4"
pi
```

- Model ids may contain slashes; `provider/modelId` splits at the first `/`.
- Entries with no matching model or no configured credentials are skipped.
- The chain starts after the current model when it is listed, otherwise from the first entry; each failure advances to the next entry.
- Switching affects only the current session and is recorded in session history; defaults are untouched and thinking level is not changed.
- Compaction tries the current model first, then the fallback chain.

Does not bypass provider review. Only handles moderation/interruption recovery and never modifies raw history, UI transcripts or exports.

To try it alone from the repository root, run `pi --no-extensions -e ./packages/pi-moderation-guard`.
For all projects, run `pi install ./packages/pi-moderation-guard`.
