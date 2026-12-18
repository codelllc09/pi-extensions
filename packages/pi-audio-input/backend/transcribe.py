"""Transcribe one PCM WAV on CPU and release the model on exit."""
import re
import sys
import wave
from array import array
from pathlib import Path

import sherpa_onnx

RATE = 16000
MODEL = Path(__file__).with_name("model")


def transcribe(path: str) -> str:
    with wave.open(path, "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected 16 kHz mono PCM16 WAV")
        recognizer = sherpa_onnx.OnlineRecognizer.from_zipformer2_ctc(
            tokens=str(MODEL / "tokens.txt"),
            model=str(MODEL / "model.int8.onnx"),
            num_threads=1,
            provider="cpu",
        )
        stream = recognizer.create_stream()
        while chunk := audio.readframes(RATE // 4):
            samples = array("h", chunk)
            stream.accept_waveform(RATE, [v / 32768 for v in samples])
            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)

        # Pad the final decoding window so short endings are not dropped.
        stream.accept_waveform(RATE, [0.0] * (RATE * 3 // 2))
        stream.input_finished()
        while recognizer.is_ready(stream):
            recognizer.decode_stream(stream)
        return mark_unknowns(recognizer.get_result(stream))


def mark_unknowns(text: str) -> str:
    """Leave one editable marker per gap and reject all-unknown input."""
    if not text.replace("<unk>", "").strip():
        return ""
    return re.sub(r"(?:<unk>\s*)+", "[听不清]", text).strip()


if __name__ == "__main__":
    print(transcribe(sys.argv[1]))
