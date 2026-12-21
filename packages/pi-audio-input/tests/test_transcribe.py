"""Exercise the local recognizer after offline setup."""
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
import wave
from array import array
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

BACKEND = Path(__file__).resolve().parents[1] / "backend"
backend = runpy.run_path(str(BACKEND / "transcribe.py"))
denoiser = runpy.run_path(str(BACKEND / "denoise.py"))
whisper = runpy.run_path(str(BACKEND / "whisper_asr.py"))


class TranscriptionTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = str(Path(directory.name) / "test.wav")

    def write_audio(self, rate=16000, samples=None):
        with wave.open(self.path, "wb") as wav:
            wav.setparams((1, 2, rate, 0, "NONE", ""))
            wav.writeframes(bytes(2 * rate) if samples is None else samples)

    def test_unknown_words(self):
        mark = backend["mark_unknowns"]
        self.assertEqual(mark("请把<unk> <unk> 改成<unk>"), "请把[听不清]改成[听不清]")
        self.assertEqual(mark("<unk> <unk>"), "")
        self.assertEqual(mark("英文<OOV> API"), "英文[听不清]API")
        self.assertEqual(mark("<OOV>\n<OOV>"), "")
        self.assertEqual(mark("请记录"), "请记录")

    def test_invalid_audio(self):
        self.write_audio(8000)
        with self.assertRaises(ValueError):
            backend["transcribe"](self.path)

    def test_missing_model_reports_install_command(self):
        self.write_audio()
        with patch.dict(backend["transcribe"].__globals__, MODEL=Path(self.path).parent):
            setup = "uv run --managed-python backend/setup.py" if sys.platform == "win32" else "backend/setup.sh"
            with self.assertRaisesRegex(FileNotFoundError, setup):
                backend["transcribe"](self.path)

    def test_cpu_and_chunk_limits(self):
        self.write_audio(samples=array("h", [1024]) * 320001)
        with patch.object(backend["sherpa_onnx"].OfflineRecognizer, "from_paraformer") as create:
            recognizer = create.return_value
            stream = recognizer.create_stream.return_value
            stream.result.text = "测试 API"
            self.assertEqual(backend["transcribe"](self.path), "测试 API\n测试 API")
            self.assertEqual(create.call_args.kwargs["num_threads"], 1)
            self.assertEqual(create.call_args.kwargs["provider"], "cpu")
            model = BACKEND / "model" / "paraformer-small"
            self.assertEqual(Path(create.call_args.kwargs["paraformer"]), model / "model.int8.onnx")
            self.assertEqual(Path(create.call_args.kwargs["tokens"]), model / "tokens.txt")
            self.assertEqual(create.call_count, 1)
            self.assertEqual(recognizer.create_stream.call_count, 2)
            self.assertEqual(recognizer.decode_stream.call_count, 2)
            chunks = stream.accept_waveform.call_args_list
            self.assertEqual([len(c.args[1]) for c in chunks], [304001, 16000])
            self.assertEqual(chunks[0].args[1][0], 1024 / 32768)

    def test_preview_replaces_one_line_with_a_bounded_recent_window(self):
        step = 12800
        pcm = b"".join(n.to_bytes(2, "little") * step for n in range(1, 8))
        output = BytesIO()
        with patch.object(backend["sherpa_onnx"].OfflineRecognizer, "from_paraformer") as create:
            recognizer = create.return_value
            stream = recognizer.create_stream.return_value
            stream.result.text = " 测试\n <unk> API "
            backend["preview"](BytesIO(pcm + bytes(2 * step * 5)), output)
            create.assert_called_once()
            self.assertEqual(create.call_args.kwargs["num_threads"], 1)
            chunks = [call.args[1] for call in stream.accept_waveform.call_args_list]
            self.assertEqual([len(c) for c in chunks[:7]], [step * i for i in (1, 2, 3, 4, 5, 5, 5)])
            self.assertEqual(chunks[6][0], 3 / 32768)
            self.assertEqual(chunks[6][-1], 7 / 32768)
            self.assertTrue(all(any(c) for c in chunks))
        lines = output.getvalue().decode("utf-8").splitlines()
        self.assertEqual(lines[:7], ["测试 [听不清]API"] * 7)
        self.assertEqual(lines[-1], "")

    def test_preview_flushes_before_eof_without_hallucinating_on_silence(self):
        command = [sys.executable, "-I", "-B", backend["__file__"], "--preview"]
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as worker:
            # Pipe writes can split a sample, but each full 800 ms produces a preview.
            worker.stdin.write(bytes(3001))
            worker.stdin.flush()
            worker.stdin.write(bytes(25600 - 3001))
            worker.stdin.flush()
            # Windows select() does not accept a pipe. Kill first if the read times out.
            with ThreadPoolExecutor(max_workers=1) as pool:
                try:
                    self.assertEqual(pool.submit(worker.stdout.readline).result(timeout=10), b"\n")
                except TimeoutError:
                    worker.kill()
                    raise
            self.assertIsNone(worker.poll())
            remaining, _ = worker.communicate(bytes(320), timeout=10)
            self.assertEqual(remaining, b"")
            self.assertEqual(worker.returncode, 0)

    def test_quiet_boundary_and_odd_tail_are_lossless(self):
        rate = 16000
        source = array("h", [500, -300]) * (22 * rate)
        source.append(12345)
        quiet = 18 * rate
        source[quiet - 320:quiet + 320] = array("h", [0]) * 640
        self.write_audio(samples=source)
        with wave.open(self.path) as audio:
            chunks = list(backend["segments"](audio))
        self.assertEqual(len(chunks[0]), quiet)
        self.assertTrue(all(16 * rate <= len(chunk) <= 20 * rate for chunk in chunks[:-1]))
        self.assertEqual(b"".join(part.tobytes() for part in chunks), source.tobytes())

    def test_truncated_audio_is_rejected(self):
        self.write_audio()
        with open(self.path, "r+b") as wav:
            wav.truncate(100)
        with wave.open(self.path) as audio, self.assertRaisesRegex(ValueError, "Incomplete"):
            list(backend["segments"](audio))

    def test_real_model_silence(self):
        self.write_audio()
        self.assertEqual(backend["transcribe"](self.path), "")

    def whisper_model(self):
        model = Path(self.path).parent
        for name in ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt"):
            (model / name).touch()
        return model

    def test_whisper_rejects_incomplete_or_remote_models(self):
        self.write_audio(samples=array("h", [1]))
        model = self.whisper_model()
        (model / "tokenizer.json").unlink()
        with self.assertRaises(FileNotFoundError):
            whisper["transcribe"](model, self.path)
        with self.assertRaises(FileNotFoundError):
            whisper["transcribe"](Path("small"), self.path)

    def test_whisper_silence_and_invalid_audio_need_no_engine(self):
        model = self.whisper_model()
        self.write_audio()
        self.assertEqual(whisper["transcribe"](model, self.path), "")
        self.write_audio(8000)
        with self.assertRaises(ValueError):
            whisper["transcribe"](model, self.path)

    def test_whisper_offline_cpu_and_lossless_windows(self):
        model = self.whisper_model()
        rate = 16000
        source = array("h", [1024]) * (91 * rate + 1)
        quiet = 88 * rate
        source[quiet - 320:quiet + 320] = array("h", [0]) * 640
        self.write_audio(samples=source)
        # The base test environment need not install either optional dependency.
        package, np = MagicMock(), MagicMock()
        decode = package.WhisperModel.return_value.transcribe
        decode.side_effect = [
            (iter([SimpleNamespace(text=" 测试"), SimpleNamespace(text=" API")]), None),
            (iter([SimpleNamespace(text=" second ")]), None),
        ]
        with patch.dict("sys.modules", faster_whisper=package, numpy=np):
            self.assertEqual(whisper["transcribe"](model, self.path), "测试 API\nsecond")
        package.WhisperModel.assert_called_once_with(
            str(model), device="cpu", compute_type="int8",
            cpu_threads=1, num_workers=1, local_files_only=True,
        )
        chunks = [call.args[0] for call in np.asarray.call_args_list]
        self.assertEqual(len(chunks[0]), quiet)
        self.assertEqual(chunks[0] + chunks[1], source)
        self.assertEqual(decode.call_count, 2)
        for call in decode.call_args_list:
            self.assertEqual(call.kwargs, dict(
                language=None, beam_size=5, vad_filter=True, condition_on_previous_text=False,
            ))

    def test_pcm16_clips_without_overflow(self):
        samples = denoiser["pcm16"]([-2, -1, -0.5, 0, 0.5, 1, 2])
        self.assertEqual(list(samples), [-32768, -32768, -16384, 0, 16384, 32767, 32767])

    def test_denoiser_rejects_wrong_rate(self):
        self.write_audio(8000)
        with self.assertRaises(ValueError):
            denoiser["denoise"](self.path, self.path + ".out")

    def test_denoiser_rejects_incomplete_inputs_and_preserves_existing_files(self):
        self.write_audio()
        with open(self.path, "r+b") as wav:
            wav.truncate(100)
        with self.assertRaises(ValueError):
            denoiser["denoise"](self.path, self.path + ".out")
        for index, data in enumerate((b"", bytes(8001))):
            with patch.object(sys, "stdin", SimpleNamespace(buffer=BytesIO(data))):
                with self.assertRaises(ValueError):
                    denoiser["denoise"]("--stream", self.path + str(index))
        original = Path(self.path).read_bytes()
        with patch.object(sys, "stdin", SimpleNamespace(buffer=BytesIO(bytes(8000)))):
            with self.assertRaises(FileExistsError):
                denoiser["denoise"]("--stream", self.path)
        self.assertEqual(Path(self.path).read_bytes(), original)

    def test_live_denoiser_writes_before_eof_and_matches_file_mode(self):
        samples = array("h", [1000, -1000, 2300]) * 3201
        self.write_audio(samples=samples)
        offline = self.path + ".offline"
        denoiser["denoise"](self.path, offline)
        if sys.byteorder != "little":
            samples.byteswap()
        pcm = samples.tobytes()
        live = Path(self.path + ".live")
        command = [sys.executable, "-I", "-B", denoiser["__file__"], "--stream", str(live)]
        with subprocess.Popen(command, stdin=subprocess.PIPE) as worker:
            # A pipe write can end halfway through a PCM16 sample.
            worker.stdin.write(pcm[:3001])
            worker.stdin.flush()
            worker.stdin.write(pcm[3001:16000])
            worker.stdin.flush()
            deadline = time.monotonic() + 10
            while worker.poll() is None and time.monotonic() < deadline:
                if live.exists() and live.stat().st_size > 44:
                    break
                time.sleep(0.01)
            self.assertIsNone(worker.poll())
            self.assertGreater(live.stat().st_size, 44)
            worker.communicate(pcm[16000:], timeout=10)
            self.assertEqual(worker.returncode, 0)
        self.assertEqual(live.read_bytes(), Path(offline).read_bytes())

    def test_real_denoiser_preserves_partial_frame_and_source(self):
        samples = array("h", [1000, -1000] * 4501)
        with wave.open(self.path, "wb") as audio:
            audio.setparams((1, 2, 16000, 0, "NONE", ""))
            audio.writeframes(samples)
        original = Path(self.path).read_bytes()
        output = self.path + ".out"
        denoiser["denoise"](self.path, output)
        with wave.open(output, "rb") as enhanced:
            self.assertEqual(enhanced.getparams()[:4], (1, 2, 16000, len(samples)))
            self.assertNotEqual(enhanced.readframes(len(samples)), samples.tobytes())
        self.assertEqual(original, Path(self.path).read_bytes())


if __name__ == "__main__":
    unittest.main()
