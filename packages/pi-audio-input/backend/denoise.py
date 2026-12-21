"""Denoise live PCM16LE from stdin or a finished microphone WAV with DPDFNet-8."""
import sys
import wave
from array import array
from collections.abc import Callable
from pathlib import Path

import sherpa_onnx

RATE = 16000
BLOCK = RATE // 4
MODEL = Path(__file__).with_name("model") / "dpdfnet8.onnx"


def denoise(source: str, destination: str) -> None:
    if source == "--stream":
        # Buffered reads coalesce arbitrary pipe writes until a full block or EOF.
        process(lambda: sys.stdin.buffer.read(BLOCK * 2), destination)
        return
    with wave.open(source, "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected 16 kHz mono PCM16 WAV")
        process(lambda: audio.readframes(BLOCK), destination, audio.getnframes())


def process(read: Callable[[], bytes], destination: str, expected: int | None = None) -> None:
    config = sherpa_onnx.OnlineSpeechDenoiserConfig()
    config.model.dpdfnet.model = str(MODEL)
    config.model.provider = "cpu"
    config.model.num_threads = 1
    if not MODEL.is_file() or not config.validate():
        setup = "uv run --managed-python backend/setup.py" if sys.platform == "win32" else "backend/setup.sh"
        raise ValueError(f"Run {setup} to install DPDFNet-8")
    model = sherpa_onnx.OnlineSpeechDenoiser(config)
    if model.sample_rate != RATE:
        raise ValueError("Expected a 16 kHz denoiser")

    with open(destination, "xb") as file, wave.open(file, "wb") as out:
        out.setparams((1, 2, RATE, 0, "NONE", ""))
        frames = 0
        while chunk := read():
            pcm = array("h", chunk)
            # wave returns native byte order. The live pipe is always little-endian.
            if expected is None and sys.byteorder != "little":
                pcm.byteswap()
            frames += len(pcm)
            samples = [v / 32768 for v in pcm]
            out.writeframesraw(pcm16(model.run(samples, RATE).samples))
            file.flush()
        if not frames or (expected is not None and expected != frames):
            raise ValueError("Incomplete input audio")
        # The last partial frame is held back until the stream ends.
        out.writeframesraw(pcm16(model.flush().samples))
        if out.getnframes() != frames:
            raise ValueError("Incomplete denoised audio")


def pcm16(samples: list[float]) -> array:
    return array("h", (max(-32768, min(32767, round(v * 32768))) for v in samples))


if __name__ == "__main__":
    denoise(sys.argv[1], sys.argv[2])
