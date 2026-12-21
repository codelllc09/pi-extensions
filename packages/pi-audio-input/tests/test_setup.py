"""Exercise offline setup in a disposable directory without downloading models."""
import hashlib
import importlib.util
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

script = Path(__file__).resolve().parents[1] / "backend" / "setup.py"


class SetupTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="pi 录音-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        spec = importlib.util.spec_from_file_location("setup", script)
        self.setup = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.setup)
        self.setup.ROOT = self.root
        self.setup.MODEL = self.root / "model"
        self.setup.MODEL.mkdir()

    def test_verified_pair_and_denoiser_are_reused_and_never_overwrite_bad_data(self):
        archive = self.root / "asr.tar.bz2"
        with tarfile.open(archive, "w:bz2") as tar:
            for name in self.setup.ASR:
                source = self.root / name
                source.write_bytes(name.encode())
                self.setup.ASR[name] = hashlib.sha256(source.read_bytes()).hexdigest()
                tar.add(source, arcname=f"{self.setup.PARAFORMER}/{name}")
        self.setup.ARCHIVE_HASH = hashlib.sha256(archive.read_bytes()).hexdigest()
        self.setup.DENOISER_HASH = hashlib.sha256(b"speech").hexdigest()

        def run(command, **kwargs):
            if command[0] == "uv":
                self.assertIn("--frozen", command)
                self.assertIn("--no-build", command)
                self.assertEqual(kwargs["env"]["UV_PROJECT_ENVIRONMENT"], str(self.root / ".venv"))
            elif command[-3].endswith(".tar.bz2"):
                shutil.copyfile(archive, command[-1])
            else:
                Path(command[-1]).write_bytes(b"speech")

        with patch.object(sys, "argv", [str(script)]), patch("subprocess.run", side_effect=run) as calls:
            self.setup.main()
            self.assertEqual(calls.call_count, 3)
            self.setup.main()
            self.assertEqual(calls.call_count, 4)
            tokens = self.setup.MODEL / "paraformer-small" / "tokens.txt"
            tokens.write_bytes(b"damaged")
            with self.assertRaisesRegex(SystemExit, "tokens.txt"):
                self.setup.main()
            self.assertEqual(tokens.read_bytes(), b"damaged")
            self.assertEqual(calls.call_count, 5)
        self.assertFalse(list(self.root.glob(".model.*")))

    def test_a_second_installer_waits_for_the_first_to_release_the_lock(self):
        copy = shutil.copyfile(script, self.root / "setup.py")
        code = """
import runpy, sys
lock = runpy.run_path(sys.argv[1])["setup_lock"]
print("ready", flush=True)
with lock():
    print("locked")
"""
        command = [sys.executable, "-I", "-B", "-c", code, copy]
        with self.setup.setup_lock():
            child = subprocess.Popen(command, stdout=subprocess.PIPE, text=True)
            self.addCleanup(child.stdout.close)
            self.addCleanup(child.wait)
            self.addCleanup(child.kill)
            self.assertEqual(child.stdout.readline().strip(), "ready")
            with self.assertRaises(subprocess.TimeoutExpired):
                child.wait(timeout=0.2)
        self.assertEqual(child.wait(timeout=5), 0)
        self.assertEqual(child.stdout.read().strip(), "locked")

    def test_failed_download_never_installs_a_partial_model(self):
        def corrupt(command, **kwargs):
            if command[0] == "curl":
                Path(command[-1]).write_bytes(b"partial")

        with patch.object(sys, "argv", [str(script)]), patch("subprocess.run", side_effect=corrupt):
            with self.assertRaisesRegex(SystemExit, "model.tar.bz2"):
                self.setup.main()
        self.assertFalse((self.setup.MODEL / "paraformer-small").exists())
        self.assertFalse(list(self.root.glob(".model.*")))

    def test_repeated_whisper_setup_links_the_same_snapshot_and_preserves_the_extra(self):
        snapshot = self.root / "缓存"
        snapshot.mkdir()
        target = self.setup.MODEL / "whisper-small"
        with patch("subprocess.check_output", return_value=str(snapshot) + "\n"):
            for _ in range(2):
                self.setup.install_whisper(self.root, target)
                self.assertTrue(target.samefile(snapshot))
        with patch.object(sys, "argv", [str(script)]), patch("subprocess.run") as calls, \
                patch.object(self.setup, "install_paraformer"), patch.object(self.setup, "install_denoiser"):
            self.setup.main()
            self.assertEqual(calls.call_args.args[0][-2:], ["--extra", "whisper"])


if __name__ == "__main__":
    unittest.main()
