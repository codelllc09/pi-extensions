# /// script
# requires-python = "==3.14.*"
# dependencies = []
# ///
"""Install the package-local offline backend only on explicit request."""
import argparse
import hashlib
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MODEL = ROOT / "model"
WINDOWS = sys.platform == "win32"
RELEASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
PARAFORMER = "sherpa-onnx-paraformer-zh-small-2024-03-09"
ARCHIVE_HASH = "da92b3db5218c5be53aad53e57d1b6e63e7fc98a0e054fbdd6dbe18e9c6b1450"
ASR = {
    "model.int8.onnx": "3ef6c19369b912f7caf3cef8e545c5ccd1a33d9d7ec792a46668dc41c4b229ec",
    "tokens.txt": "4b2d964e18b9cf139b473003b6698fb2ed9a2a5ec55b93daa677b28f578897aa",
}
DENOISER_HASH = "2751c1f5a4e849d23a07c675b4c838158b249b42152f10cc318522dd339134f0"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--whisper-small", action="store_true")
    args = parser.parse_args()
    with setup_lock():
        whisper = MODEL / "whisper-small"
        # A repair of the default model must preserve the optional worker.
        extras = ["--extra", "whisper"] if args.whisper_small or whisper.is_symlink() or whisper.is_junction() else []
        env = dict(os.environ, UV_PROJECT_ENVIRONMENT=str(ROOT / ".venv"))
        env.pop("VIRTUAL_ENV", None)
        subprocess.run(
            ["uv", "sync", "--frozen", "--no-build", "--managed-python", "--python", "3.14", *extras],
            cwd=ROOT, env=env, check=True,
        )
        MODEL.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT, prefix=".model.") as directory:
            stage = Path(directory)
            install_paraformer(stage)
            install_denoiser(stage)
            if args.whisper_small:
                install_whisper(stage, whisper)


@contextmanager
def setup_lock():
    """Hold the same lock throughout sync, verification and installation."""
    if WINDOWS:
        import msvcrt

        MODEL.mkdir(exist_ok=True)
        with (MODEL / ".setup.lock").open("a+b") as lock:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
            yield
    else:
        import fcntl

        fd = os.open(ROOT, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)


def install_paraformer(stage: Path):
    target = MODEL / "paraformer-small"
    if target.exists():
        for name, digest in ASR.items():
            verify(target / name, digest)
        return

    archive = stage / "model.tar.bz2"
    download(f"asr-models/{PARAFORMER}.tar.bz2", archive, ARCHIVE_HASH)
    pair = stage / target.name
    pair.mkdir()
    with tarfile.open(archive, "r:bz2") as tar:
        for name, digest in ASR.items():
            with tar.extractfile(f"{PARAFORMER}/{name}") as source, (pair / name).open("xb") as output:
                shutil.copyfileobj(source, output)
            verify(pair / name, digest)
    pair.rename(target)


def install_denoiser(stage: Path):
    target = MODEL / "dpdfnet8.onnx"
    if target.exists():
        verify(target, DENOISER_HASH)
        return
    download("speech-enhancement-models/" + target.name, stage / target.name, DENOISER_HASH)
    (stage / target.name).rename(target)


def install_whisper(stage: Path, target: Path):
    python = ROOT / ".venv" / ("Scripts/python.exe" if WINDOWS else "bin/python")
    snapshot = Path(subprocess.check_output(
        [python, "-I", "-B", ROOT / "setup_whisper.py"], encoding="utf-8",
    ).strip())
    if target.resolve() == snapshot.resolve():
        return
    if target.exists() and not target.is_symlink():
        raise SystemExit("Move the existing backend/model/whisper-small aside and retry.")
    link = stage / target.name
    if WINDOWS:
        # A directory junction needs no developer mode or symlink privilege.
        subprocess.run(["node", "-e", "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')",
                        "--", snapshot, link], check=True)
    else:
        link.symlink_to(snapshot, target_is_directory=True)
    link.replace(target)
    print("whisper-small ready")


def download(name: str, path: Path, digest: str):
    subprocess.run(["curl", "--fail", "--location", "--silent", "--show-error", "--retry", "3",
                    f"{RELEASE}/{name}", "-o", path], check=True)
    verify(path, digest)


def verify(path: Path, expected: str):
    if path.is_file():
        with path.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() == expected:
                return
    raise SystemExit(f"Verification failed for {path.name}. Move the affected model aside and retry.")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        raise SystemExit(error.returncode) from None
