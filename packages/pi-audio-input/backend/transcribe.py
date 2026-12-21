"""Transcribe Chinese and English with one CPU worker per recording."""
import re
import sys
import wave
from array import array
from pathlib import Path
from typing import BinaryIO

import sherpa_onnx

RATE = 16000
MODEL = Path(__file__).with_name("model") / "paraformer-small"


def transcribe(path: str) -> str:
    with wave.open(path, "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected 16 kHz mono PCM16 WAV")
        recognizer = load_recognizer()
        # Paraformer can hallucinate words even on digital silence.
        parts = (decode(recognizer, samples) for samples in segments(audio) if any(samples))
        return mark_unknowns("\n".join(parts))


def preview(source: BinaryIO, output: BinaryIO) -> None:
    """Refresh a four-second caption every 800 ms. Only the final WAV supplies the prompt."""
    recognizer = load_recognizer()
    window = array("h")
    step_bytes = RATE * 2 * 4 // 5
    # Buffered stdin combines partial pipe writes. A shorter final block is superseded by the WAV.
    while len(data := source.read(step_bytes)) == step_bytes:
        block = array("h", data)
        if sys.byteorder != "little":
            block.byteswap()
        window.extend(block)
        del window[:-4 * RATE]
        text = mark_unknowns(decode(recognizer, window)) if any(window) else ""
        output.write(" ".join(text.split()).encode("utf-8") + b"\n")
        output.flush()


def load_recognizer() -> sherpa_onnx.OfflineRecognizer:
    if not all((MODEL / name).is_file() for name in ("model.int8.onnx", "tokens.txt")):
        setup = "uv run --managed-python backend/setup.py" if sys.platform == "win32" else "backend/setup.sh"
        raise FileNotFoundError(f"Run {setup} to install bilingual Paraformer Small.")
    return sherpa_onnx.OfflineRecognizer.from_paraformer(
        tokens=str(MODEL / "tokens.txt"),
        paraformer=str(MODEL / "model.int8.onnx"),
        num_threads=1,
        provider="cpu",
    )


def decode(recognizer: sherpa_onnx.OfflineRecognizer, samples: array) -> str:
    stream = recognizer.create_stream()
    stream.accept_waveform(RATE, array("f", (v / 32768 for v in samples)))
    recognizer.decode_stream(stream)
    return stream.result.text.strip()


def segments(audio: wave.Wave_read):
    """Bound each inference window without dropping or duplicating samples."""
    while remaining := audio.getnframes() - audio.tell():
        count = min(remaining, 20 * RATE)
        samples = array("h", audio.readframes(count))
        if len(samples) != count:
            raise ValueError("Incomplete WAV audio")
        if count < remaining:
            # Compare 40 ms windows from 16 to 20 s and leave at least 1 s for the tail.
            hop = RATE // 50
            end = min(count - hop, remaining - RATE)
            cut = min(
                range(end, 16 * RATE - 1, -hop),
                key=lambda i: sum(v * v for v in samples[i - hop:i + hop]),
            )
            audio.setpos(audio.tell() - (count - cut))
            del samples[cut:]
        yield samples


def mark_unknowns(text: str) -> str:
    """Leave one editable marker per gap and reject all-unknown input."""
    text = text.replace("<OOV>", "<unk>")
    if not text.replace("<unk>", "").strip():
        return ""
    return re.sub(r"(?:<unk>\s*)+", "[听不清]", text).strip()


if __name__ == "__main__":
    if sys.argv[1] == "--preview":
        preview(sys.stdin.buffer, sys.stdout.buffer)
    else:
        sys.stdout.buffer.write(transcribe(sys.argv[1]).encode("utf-8") + b"\n")
