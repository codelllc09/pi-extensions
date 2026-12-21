"""Run one offline faster-whisper CPU worker per recording."""
import os
import sys
import wave
from array import array
from pathlib import Path

RATE = 16000
MODEL_FILES = ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt")


def transcribe(model: Path, path: str) -> str:
    # Without tokenizer.json faster-whisper can fall back to a remote tokenizer.
    if not model.is_absolute() or not all((model / name).is_file() for name in MODEL_FILES):
        raise FileNotFoundError("Expected a complete local faster-whisper model directory.")
    with wave.open(path, "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected 16 kHz mono PCM16 WAV")
        engine = None
        parts = []
        for samples in windows(audio):
            if not any(samples):
                continue
            if engine is None:
                import numpy as np
                from faster_whisper import WhisperModel

                engine = WhisperModel(
                    str(model), device="cpu", compute_type="int8",
                    cpu_threads=1, num_workers=1, local_files_only=True,
                )
            segments, _ = engine.transcribe(
                np.asarray(samples, dtype=np.float32) / 32768.0,
                language=None, beam_size=5, vad_filter=True, condition_on_previous_text=False,
            )
            text = "".join(segment.text for segment in segments).strip()
            if text:
                parts.append(text)
        return "\n".join(parts)


def windows(audio: wave.Wave_read):
    """Split near a quiet point in the last four seconds of each 90 s window."""
    while remaining := audio.getnframes() - audio.tell():
        count = min(remaining, 90 * RATE)
        samples = array("h", audio.readframes(count))
        if len(samples) != count:
            raise ValueError("Incomplete WAV audio")
        if sys.byteorder != "little":
            samples.byteswap()
        if count < remaining:
            hop = RATE // 50
            end = min(count - hop, remaining - RATE)
            cut = min(
                range(end, count - 4 * RATE - 1, -hop),
                key=lambda i: sum(v * v for v in samples[i - hop:i + hop]),
            )
            audio.setpos(audio.tell() - (count - cut))
            del samples[cut:]
        yield samples


if __name__ == "__main__":
    os.environ.update(
        HF_HUB_OFFLINE="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1",
    )
    sys.stdout.buffer.write(transcribe(Path(sys.argv[1]), sys.argv[2]).encode("utf-8"))
