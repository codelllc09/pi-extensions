"""Stream a microphone WAV through DPDFNet-8 and exit before ASR starts."""
import sys
import wave
from array import array
from pathlib import Path

import sherpa_onnx

RATE = 16000
MODEL = Path(__file__).with_name("model") / "dpdfnet8.onnx"


def denoise(source: str, destination: str) -> None:
    with wave.open(source, "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected 16 kHz mono PCM16 WAV")
        config = sherpa_onnx.OnlineSpeechDenoiserConfig()
        config.model.dpdfnet.model = str(MODEL)
        config.model.provider = "cpu"
        config.model.num_threads = 1
        if not MODEL.is_file() or not config.validate():
            raise ValueError("Run backend/setup.sh to install DPDFNet-8")
        model = sherpa_onnx.OnlineSpeechDenoiser(config)
        if model.sample_rate != RATE:
            raise ValueError("Expected a 16 kHz denoiser")

        with open(destination, "xb") as file, wave.open(file, "wb") as out:
            out.setparams(audio.getparams())
            while chunk := audio.readframes(RATE // 4):
                samples = [v / 32768 for v in array("h", chunk)]
                out.writeframesraw(pcm16(model.run(samples, RATE).samples))
            # The last partial frame is held back until the stream ends.
            out.writeframesraw(pcm16(model.flush().samples))
            if not out.getnframes() or out.getnframes() != audio.getnframes():
                raise ValueError("Incomplete denoised audio")


def pcm16(samples: list[float]) -> array:
    return array("h", (max(-32768, min(32767, round(v * 32768))) for v in samples))


if __name__ == "__main__":
    denoise(sys.argv[1], sys.argv[2])
