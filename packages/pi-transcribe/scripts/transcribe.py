#!/usr/bin/env python3
"""pi-transcribe analyzer — video/audio/URL → timestamped transcript.
ASR runs locally; subtitle fetching and URL audio download use the network.

Lanes:
  subtitle  yt-dlp platform AI subtitles (URL sources; instant; quality
            UNVERIFIED — the calling model reads a sample and judges.
            The tool fetches, it never judges.)
  asr       ffmpeg → 16k mono wav → engine:
              sensevoice  iic/SenseVoiceSmall + fsmn-vad stitch
                          (zh/yue/en/ja/ko, fast, built-in punctuation;
                          NO native timestamps — VAD boundaries stitched,
                          validated RTF≈0.035–0.12 @4 threads)
              whisper     faster-whisper (optional install; native
                          timestamps, keeps English loanwords better)

Output: one JSON object on stdout. Transcripts are verbatim — correction
is downstream work, never this tool's job.

Progress (--progress flag, used by the TS host): machine-parsable lines
`PROGRESS\t<kind>\t<vals...>` on stdout before the final JSON — kinds:
  stage     text stage change (loading models / vad / downloading audio ...)
  download  percent, e.g. `PROGRESS\tdownload\t42.1%`
  seg       done/total segments (`total` 0/absent = unknown, e.g. whisper)
Throttled to >=2s (stages and force bypass). Stdout stays pure JSON without
the flag, so CLI/tests see zero change.
"""
import argparse, glob, json, os, re, shutil, signal, subprocess, sys, tempfile, threading, time

YTDLP = shutil.which("yt-dlp") or os.path.expanduser("~/.local/bin/yt-dlp")

PROGRESS_ON = False  # set by --progress; without it stdout is pure JSON
_last_prog = [0.0]

def progress(kind, *vals, force=False):
    if not PROGRESS_ON:
        return
    now = time.time()
    if kind != "stage" and not force and now - _last_prog[0] < 2.0:
        return
    _last_prog[0] = now
    print("PROGRESS\t" + "\t".join([kind, *map(str, vals)]), flush=True)

def _sigterm(signum, frame):
    # host aborts by SIGTERM to the whole process group: unwind as an exception
    # so TemporaryDirectory cleans up and subprocess.run kills its child,
    # instead of the default hard exit that leaks both
    sys.exit(143)

def ffprobe_duration(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "csv=p=0", path], capture_output=True, text=True)
    try:
        return float(r.stdout.strip())
    except Exception:
        return None

def to_wav16k(src, tmpdir):
    """Any media (audio/video/URL-download) → 16k mono wav. ffmpeg always:
    cheap, uniform, and libsndfile can't read m4a/mp4 anyway."""
    out = os.path.join(tmpdir, "a16k.wav")
    r = subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", src, "-vn",
                        "-ac", "1", "-ar", "16000", out], capture_output=True, text=True)
    if r.returncode != 0 or not os.path.exists(out):
        raise RuntimeError(f"ffmpeg failed: {r.stderr.strip()[:200]}")
    return out

def _ytdlp_cmd(args, url, cookies, proxy):
    cmd = [YTDLP, *args, url]
    if cookies:
        cmd += ["--cookies", cookies]
    if proxy:
        cmd += ["--proxy", proxy]
    return cmd

YTDLP_PCT = re.compile(r"\[download\]\s+(\d{1,3}(?:\.\d+)?)%")

def run_ytdlp(args, url, cookies=None, proxy=None):
    if not PROGRESS_ON:  # original path, byte-for-byte behavior
        return subprocess.run(_ytdlp_cmd(args, url, cookies, proxy),
                              capture_output=True, text=True, timeout=300)
    # progress path: --newline makes every update a fresh parseable line; scan
    # stdout live for download %, merge stderr into it (small, no pipe deadlock),
    # watchdog kill keeps the old 300s timeout
    p = subprocess.Popen(_ytdlp_cmd(["--newline", *args], url, cookies, proxy),
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    watchdog = threading.Timer(300, p.kill)
    watchdog.daemon = True
    watchdog.start()
    out = []
    for line in p.stdout:
        out.append(line)
        m = YTDLP_PCT.search(line)
        if m:
            progress("download", f"{m.group(1)}%")
    p.wait()
    watchdog.cancel()
    return subprocess.CompletedProcess(p.args, p.returncode, stdout="".join(out), stderr="")

TS_RE = re.compile(r"(\d{2}):(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[.,](\d{3})")

def parse_vtt(path):
    """VTT → [{start,end,text}]; rolling-caption dedup (identical consecutive
    cue text merges by extending the previous cue)."""
    cues, cur = [], None
    for raw in open(path, encoding="utf-8", errors="replace"):
        line = raw.strip()
        m = TS_RE.match(line)
        if m:
            if cur and cur[2].strip():
                cues.append(cur)
            g = [int(x) for x in m.groups()]
            cur = [g[0]*3600 + g[1]*60 + g[2] + g[3]/1000,
                   g[4]*3600 + g[5]*60 + g[6] + g[7]/1000, ""]
        elif cur is not None and line and not line.startswith(("WEBVTT", "Kind:", "Language:")) and not line.isdigit():
            cur[2] += line + "\n"
    if cur and cur[2].strip():
        cues.append(cur)
    out = []
    for s, e, t in cues:
        t = t.strip()
        if out and t == out[-1][2]:
            out[-1][1] = e  # rolling caption: same text again → extend window
        else:
            out.append([s, e, t])
    return [{"start": round(s, 2), "end": round(e, 2), "text": t} for s, e, t in out]

def lane_subtitle(url, cookies, a_proxy):
    progress("stage", "fetching subtitles")
    with tempfile.TemporaryDirectory(prefix="pi-transcribe-sub-") as tmp:
        # --write-subs AND --write-auto-subs: bilibili exposes its AI subs
        # as REGULAR subs (ai-zh, srt) while youtube-style platforms use auto-subs
        r = run_ytdlp(["--skip-download", "--write-subs", "--write-auto-subs",
                       "--sub-langs", "zh-Hans,ai-zh,zh-CN,zh,en",
                       "-o", os.path.join(tmp, "sub.%(ext)s"), "--no-playlist"], url, cookies, a_proxy)
        vtts = sorted(glob.glob(os.path.join(tmp, "sub.*")), key=lambda p: ("ai-zh" not in p, p))
        vtts = [p for p in vtts if p.endswith((".vtt", ".srt"))]
        if not vtts:
            return {"available": False,
                    "reason": f"no auto subtitles (yt-dlp: {r.stderr.strip()[-120:] or r.stdout.strip()[-120:]})"}
        lines = parse_vtt(vtts[0])
        if not lines:
            return {"available": False, "reason": "subtitle file present but empty"}
        return {"available": True, "lang": os.path.basename(vtts[0]), "lines": lines,
                "note": "AI subtitles, quality UNVERIFIED — read the first ~200 chars and judge: "
                        "if missing/empty or clearly mismatched to the video topic, rerun mode='asr'"}

def download_audio(url, cookies, proxy):
    progress("stage", "downloading audio")
    tmp = tempfile.mkdtemp(prefix="pi-transcribe-dl-")  # NOT auto-cleaned: model may want the artifact
    r = run_ytdlp(["-x", "-f", "bestaudio", "--no-playlist",
                   "-o", os.path.join(tmp, "dl.%(ext)s")], url, cookies, proxy)
    files = sorted(glob.glob(os.path.join(tmp, "dl.*")))
    if not files:
        # progress mode merges yt-dlp stderr into stdout — fall back to its tail
        tail = (r.stderr or "").strip()[-160:] or (r.stdout or "").strip()[-160:]
        raise RuntimeError(f"download failed: {tail}")
    return files[0]

def asr_transcribe(asr, slices, language):
    """One batch generate — or, with progress on, chunked batches grouped by
    ~batch_size_s of audio (same packing funasr does internally; slices are
    independent so per-slice output is identical either way), reporting
    `seg done/total` after each chunk."""
    if not (PROGRESS_ON and len(slices) > 1):
        return asr.generate(input=slices, cache={}, language=language, use_itn=True,
                            batch_size_s=300, disable_pbar=True)
    groups, cur, cur_s = [], [], 0.0
    for sl in slices:
        dur = len(sl) / 16000
        if cur and cur_s + dur > 300:
            groups.append(cur)
            cur, cur_s = [], 0.0
        cur.append(sl)
        cur_s += dur
    if cur:
        groups.append(cur)
    res, done = [], 0
    for g in groups:
        res.extend(asr.generate(input=g, cache={}, language=language, use_itn=True,
                                batch_size_s=300, disable_pbar=True))
        done += len(g)
        progress("seg", done, len(slices), force=(done == len(slices)))
    return res

def vad_stitch(wav_path, threads, gap_ms, max_seg_s, language, device):
    """SenseVoice has no native timestamps → fsmn-vad gives ms-level speech
    boundaries; force-split overlong chunks, merge short gaps, transcribe
    slices in one batch, stitch back. Validated 2026-11-01 (RTF 0.054).
    VAD stays on CPU (streaming, tiny); ASR honors --device — benchmarked
    vad=cpu+asr=cuda RTF 0.006 on RTX 4090 vs 0.055 on CPU."""
    import torch
    torch.set_num_threads(threads)
    import io as _io
    import contextlib as _ctx
    import soundfile as sf
    from funasr import AutoModel
    # funasr AutoModel prints its version banner to STDOUT on every init —
    # this tool's contract is pure JSON on stdout, so swallow it.
    progress("stage", "loading vad")
    with _ctx.redirect_stdout(_io.StringIO()):
        vad = AutoModel(model="fsmn-vad", disable_update=True, device="cpu", log_level="ERROR")
    audio, sr = sf.read(wav_path, dtype="float32")
    if sr != 16000:
        raise RuntimeError(f"expected 16k wav, got {sr}")
    dur = len(audio) / sr
    progress("stage", "vad")
    chunks = vad.generate(input=audio, cache={}, disable_pbar=True)[0]["value"]  # ms pairs
    # force-split chunks longer than max_seg_s
    split = []
    for s, e in chunks:
        s, e = s / 1000, e / 1000
        while e - s > max_seg_s:
            split.append([s, s + max_seg_s]); s += max_seg_s
        split.append([s, e])
    # merge neighbours: gap < gap_ms and total ≤ max_seg_s
    utts = []
    for s, e in split:
        if utts and s - utts[-1][1] < gap_ms / 1000 and e - utts[-1][0] <= max_seg_s:
            utts[-1][1] = e
        else:
            utts.append([s, e])
    slices = [audio[int(s * sr):int(e * sr)] for s, e in utts]
    if not slices:
        # Silent media (screen demos without narration, music-only) is a
        # normal result, not an error: noSpeech flag + empty segments, exit 0.
        # SenseVoice is NOT loaded on this path — VAD alone decides, fast.
        # The caller model should route to frame sampling (ffmpeg + read),
        # never retry ASR.
        return {"engine": "sensevoice", "language": language, "rtf": None,
                "inferS": 0.0, "noSpeech": True, "segments": [], "text": ""}
    progress("stage", "loading asr")
    with _ctx.redirect_stdout(_io.StringIO()):
        asr = AutoModel(model="iic/SenseVoiceSmall", disable_update=True, device=device, log_level="ERROR")
    t0 = time.time()
    res = asr_transcribe(asr, slices, language)
    infer = time.time() - t0
    strip = lambda t: re.sub(r"<\|[^|]+\|>", "", t or "").strip()
    segments = [{"start": round(s, 2), "end": round(e, 2), "text": strip(r.get("text"))}
                for (s, e), r in zip(utts, res) if strip(r.get("text"))]
    return {"engine": "sensevoice", "language": language, "rtf": round(infer / dur, 3) if dur else None,
            "inferS": round(infer, 1), "segments": segments,
            "text": "".join(s["text"] for s in segments)}

def whisper_stitch(wav_path, model_size, language, device):
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        raise RuntimeError("engine 'whisper' needs faster-whisper: "
                           "uv pip install -p <analyzer-python> faster-whisper "
                           "(see README; models download on first use)")
    import soundfile as sf
    dur = len(sf.read(wav_path, dtype="float32")[0]) / 16000
    progress("stage", "loading models")
    m = WhisperModel(model_size, device=device, compute_type="float16" if device.startswith("cuda") else "int8")
    t0 = time.time()
    gen, info = m.transcribe(wav_path, language=None if language == "auto" else language,
                             vad_filter=True, beam_size=5)
    segments, n = [], 0
    for s in gen:  # lazy generator: iteration IS the transcription
        n += 1
        progress("seg", n)  # total unknown until iteration ends
        if s.text.strip():
            segments.append({"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()})
    infer = time.time() - t0
    out = {"engine": "whisper", "language": info.language, "rtf": round(infer / dur, 3) if dur else None,
           "inferS": round(infer, 1), "segments": segments,
           "text": " ".join(s["text"] for s in segments)}
    if not n:  # vad_filter skipped everything — same noSpeech contract as sensevoice
        out["noSpeech"] = True
    return out

def lane_asr(source, engine, language, threads, gap_ms, max_seg_s, whisper_model, cookies, a_proxy, device):
    with tempfile.TemporaryDirectory(prefix="pi-transcribe-asr-") as tmp:
        media = source
        if re.match(r"^https?://", source):
            media = download_audio(source, cookies, a_proxy)
        progress("stage", "extracting audio")
        wav = to_wav16k(media, tmp)
        dur = ffprobe_duration(wav)
        out = whisper_stitch(wav, whisper_model, language, device) if engine == "whisper" \
            else vad_stitch(wav, threads, gap_ms, max_seg_s, language, device)
        out["duration"] = round(dur, 1) if dur else None
        return out

def mmss(s):
    return f"{int(s)//60:02d}:{int(s)%60:02d}"

def write_artifact(source, result):
    """Long transcripts must survive the render limit: write the full thing
    next to a LOCAL source as <source>.transcript.md; URLs stay render-only
    (download locally first if you need the artifact)."""
    result["artifact"] = None
    if re.match(r"^https?://", source) or not os.path.isfile(source):
        return
    if result.get("asr"):
        a = result["asr"]
        segs, meta = a["segments"], f"engine={a['engine']} lang={a.get('language')} rtf={a['rtf']}"
    elif (result.get("subtitle") or {}).get("available"):
        segs = result["subtitle"]["lines"]
        meta = "engine=platform-subs"
    else:
        return
    if not segs:
        return
    path = source + ".transcript.md"
    with open(path, "w", encoding="utf-8") as f:
        f.write(f"# transcript: {os.path.basename(source)}\n\n- {meta}\n- duration: {result.get('duration')}s | segments: {len(segs)}\n\n")
        for s in segs:
            f.write(f"[{mmss(s['start'])}-{mmss(s['end'])}] {s['text']}\n")
    result["artifact"] = path

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source")
    ap.add_argument("--mode", default="auto", choices=["auto", "asr", "subtitle"])
    ap.add_argument("--engine", default="sensevoice", choices=["sensevoice", "whisper"])
    ap.add_argument("--language", default="zh")
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--gap-ms", type=int, default=800)
    ap.add_argument("--max-seg-s", type=int, default=30)
    ap.add_argument("--whisper-model", default="small")
    ap.add_argument("--device", default="cpu", choices=["cpu", "cuda"])
    ap.add_argument("--cookies", default=None)
    ap.add_argument("--proxy", default=None)
    ap.add_argument("--progress", action="store_true",
                    help="emit PROGRESS\t... lines on stdout before the JSON (for the TS host)")
    a = ap.parse_args()

    global PROGRESS_ON
    PROGRESS_ON = a.progress
    signal.signal(signal.SIGTERM, _sigterm)

    is_url = bool(re.match(r"^https?://", a.source))
    result = {"source": a.source, "modeUsed": a.mode, "duration": None,
              "subtitle": None, "asr": None, "error": None}
    try:
        if a.mode == "subtitle" or (a.mode == "auto" and is_url):
            if is_url:
                result["subtitle"] = lane_subtitle(a.source, a.cookies, a.proxy)
            else:
                result["subtitle"] = {"available": False,
                                      "reason": "local source has no subtitle track — use mode='asr'"}
            if a.mode == "subtitle":
                return print(json.dumps(result, ensure_ascii=False))
            if result["subtitle"].get("available"):
                lines = result["subtitle"]["lines"]
                result["duration"] = lines[-1]["end"] if lines else None
                return print(json.dumps(result, ensure_ascii=False))
        # asr (forced, or auto fallback)
        result["asr"] = lane_asr(a.source, a.engine, a.language, a.threads,
                                 a.gap_ms, a.max_seg_s, a.whisper_model, a.cookies, a.proxy, a.device)
        result["duration"] = result["asr"].get("duration")
    except Exception as e:
        result["error"] = str(e)[:400]
    try:
        write_artifact(a.source, result)
    except Exception as e:  # artifact is a bonus — never lose the transcript to it
        result["artifact"] = None
        print(f"artifact write failed: {str(e)[:200]}", file=sys.stderr)
    print(json.dumps(result, ensure_ascii=False))

if __name__ == "__main__":
    main()
