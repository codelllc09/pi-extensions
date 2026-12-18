"""Exercise the local recognizer after running backend/setup.sh."""
import runpy
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

backend = runpy.run_path(str(Path(__file__).resolve().parents[1] / "backend/transcribe.py"))


class TranscriptionTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = str(Path(directory.name) / "test.wav")

    def write_audio(self, rate=16000):
        with wave.open(self.path, "wb") as wav:
            wav.setparams((1, 2, rate, 0, "NONE", ""))
            wav.writeframes(bytes(2 * rate))

    def test_unknown_words(self):
        mark = backend["mark_unknowns"]
        self.assertEqual(mark("请把<unk> <unk> 改成<unk>"), "请把[听不清]改成[听不清]")
        self.assertEqual(mark("<unk> <unk>"), "")
        self.assertEqual(mark("请记录"), "请记录")

    def test_invalid_audio(self):
        self.write_audio(8000)
        with self.assertRaises(ValueError):
            backend["transcribe"](self.path)

    def test_cpu_and_chunk_limits(self):
        self.write_audio()
        with patch.object(backend["sherpa_onnx"].OnlineRecognizer, "from_zipformer2_ctc") as create:
            recognizer = create.return_value
            recognizer.is_ready.return_value = False
            recognizer.get_result.return_value = "测试"
            self.assertEqual(backend["transcribe"](self.path), "测试")
            self.assertEqual(create.call_args.kwargs["num_threads"], 1)
            self.assertEqual(create.call_args.kwargs["provider"], "cpu")
            stream = recognizer.create_stream.return_value
            chunks = stream.accept_waveform.call_args_list
            self.assertEqual([len(c.args[1]) for c in chunks[:-1]], [4000] * 4)
            self.assertGreaterEqual(len(chunks[-1].args[1]), 16000)
            stream.input_finished.assert_called_once()

    def test_real_model_silence(self):
        self.write_audio()
        self.assertEqual(backend["transcribe"](self.path), "")


if __name__ == "__main__":
    unittest.main()
