"""Transcribe Chinese and English with one CPU worker per recording."""
import re
import sys
import wave
from array import array
from pathlib import Path

import sherpa_onnx

RATE = 16000
MODEL = Path(__file__).with_name("model") / "paraformer-small"


def transcribe(path: str) -> str:
    with wave.open(path, "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected 16 kHz mono PCM16 WAV")
        if not all((MODEL / name).is_file() for name in ("model.int8.onnx", "tokens.txt")):
            raise FileNotFoundError("Run backend/setup.sh to install bilingual Paraformer Small.")
        recognizer = sherpa_onnx.OfflineRecognizer.from_paraformer(
            tokens=str(MODEL / "tokens.txt"),
            paraformer=str(MODEL / "model.int8.onnx"),
            num_threads=1,
            provider="cpu",
        )
        parts = []
        for samples in segments(audio):
            # Paraformer can hallucinate words even on digital silence.
            if not any(samples):
                continue
            stream = recognizer.create_stream()
            stream.accept_waveform(RATE, array("f", (v / 32768 for v in samples)))
            recognizer.decode_stream(stream)
            parts.append(stream.result.text.strip())
        return mark_unknowns("\n".join(parts))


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
    print(transcribe(sys.argv[1]))
