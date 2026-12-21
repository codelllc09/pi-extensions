"""Locate or download Whisper Small during explicit setup only."""
import sys
from pathlib import Path

from huggingface_hub import hf_hub_download
from huggingface_hub.errors import LocalEntryNotFoundError

REPO = "Systran/faster-whisper-small"
REVISION = "536b0662742c02347bc0e980a01041f333bce120"


def install() -> Path:
    for name in ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt"):
        try:
            file = hf_hub_download(REPO, name, revision=REVISION, local_files_only=True)
        except LocalEntryNotFoundError:
            file = hf_hub_download(REPO, name, revision=REVISION)
    return Path(file).absolute().parent


if __name__ == "__main__":
    sys.stdout.buffer.write(str(install()).encode("utf-8") + b"\n")
