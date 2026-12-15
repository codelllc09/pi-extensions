**English** · [简体中文](./docs/README.zh-CN.md)

# pi-transcribe

> **Unmaintained.** The repository's bulk installer skips this package. See [Install](#install) for manual setup.

One `transcribe()` tool (npm package `pi-transcribe`): speech in audio or
video — talks, conversations, media URLs — becomes timestamped text. Two
lanes, the calling model is the router. No cloud ASR and no VLM: platform
subtitles and URL audio need the network, ASR runs locally. Video without
speech is out of scope (`NO SPEECH DETECTED`, not a description).

Renamed from `pi-hear` (now deprecated on npm); the config file was renamed too — see Install.

```
transcribe(source)                source = URL → AI subtitles first (instant,
                                        quality UNVERIFIED — model judges);
                                 source = local file → local ASR
transcribe(source, mode="asr")     ffmpeg → 16k mono → engine, timestamps forced
transcribe(source, mode="subtitle") force subtitle lane (URL only)
```

## Lanes

| Lane | Engine | Cost | Notes |
|---|---|---|---|
| subtitle | yt-dlp subs | ~seconds (network) | Requires a working `yt-dlp` (`yt-dlp --version`): a broken install surfaces as "no subtitles". Bilibili AI subs (`ai-zh`) need login cookies and ride the *regular* subtitles flag (`--write-subs`); both subs flags are on, so YouTube-style auto-subs work too. Quality unverified — the calling model reads the first ~200 chars before trusting |
| asr (default engine) | SenseVoiceSmall + fsmn-vad stitching | RTF 0.035–0.12 @ 4 threads, CPU (typically 0.04–0.07) | zh/yue/en/ja/ko; punctuation + ITN built in; **no native timestamps → VAD stitching** (validated) |
| asr (engine=whisper) | faster-whisper (optional install) | RTF ≈0.1 (small/int8, measured) | native timestamps; keeps English loanwords better |

Engine trade-off (fixture-judged): pure Chinese → sensevoice; mixed zh/en
technical speech → whisper ("CodeReview" comes out as "coded review" under
sensevoice). No overall winner — switchable via config.

## Install

```bash
# 1) analyzer deps — install into a Python venv (torch is separate: it must
#    come from the CPU index, the PyPI linux default bundles CUDA you don't need)
uv pip install -p ~/.virtualenvs/main/bin/python -r scripts/requirements.txt
uv pip install -p ~/.virtualenvs/main/bin/python "torch==2.9.1" \
    --index-url https://download.pytorch.org/whl/cpu

# 2) the extension
pi install npm:pi-transcribe
```

(`scripts/requirements.txt` ships in the npm package next to `transcribe.ts`; run
step 1 from the repo, or from the installed package dir.)

Or try it once without persisting, from the root of a clone of this repo:

```bash
pi -e ./packages/pi-transcribe
```

System deps (not pip): `ffmpeg`/`ffprobe`, `yt-dlp`.

Config `~/.pi/agent/pi-transcribe.json` (all keys optional; the legacy `pi-hear.json` is read when the new file is absent):

```jsonc
{
  "engine": "sensevoice",
  "whisperModel": "small",
  "device": "cpu",          // "cuda" puts ASR on GPU; VAD stays CPU
  "threads": 4,
  "language": "zh",
  "gapMs": 800,             // VAD stitch: merge utterances with gaps below this
  "maxSegS": 30,            // VAD stitch: force-split segments longer than this
  "pythonPath": "~/.virtualenvs/main/bin/python",
  "cookiesFile": "~/secrets/bilibili-cookies.txt",  // member-only sources
  "proxy": "http://127.0.0.1:7897"                   // plumbed to yt-dlp
}
```

## Design

- Pure measurement: verbatim transcripts, no semantic judgment — subtitle
  quality checks belong to the calling model, corrections belong to the
  downstream pipeline.
- SenseVoice has no native timestamps → millisecond VAD boundaries + forced
  splits (> `maxSegS`) + gap merging (< `gapMs`) + batched transcription +
  stitching. Timestamps must exist and be monotonic (test-enforced).
- ASR is CPU-heavy: roughly 2–7 min per hour of audio at 4 threads — the
  tool description orders the model to warn the user with a duration×RTF
  estimate before long media.
- Local sources get a `<source>.transcript.md` artifact and a 50-segment
  preview in the tool output; URL transcripts are render-only and cap at 12k
  chars. Batch/production work should use a batch pipeline, not this
  interactive tool.
- No-speech media (silent screen demos, music-only) is a normal result:
  `NO SPEECH DETECTED` + empty segments, exit 0 — the caller model must go
  visual, not retry. On the sensevoice lane, SenseVoice is not even loaded
  (VAD decides alone).
- Visual frames are out of scope — `ffmpeg` sampling + `read` (image
  attachments), or a video-analysis tool such as pi-web-access's
  `fetch_content`, composes.

Cross-engine fixture in the repo (not shipped on npm):
`tests/fixtures/MANIFEST.md`.

## License

MIT — see [LICENSE](./LICENSE).
