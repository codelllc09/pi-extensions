"""Locate or download a pinned Whisper snapshot during explicit setup only."""
import sys
from pathlib import Path

from huggingface_hub import hf_hub_download
from huggingface_hub.errors import LocalEntryNotFoundError

REVISIONS = {
    "whisper-small": "536b0662742c02347bc0e980a01041f333bce120",
    "whisper-medium": "08e178d48790749d25932bbc082711ddcfdfbc4f",
}


def install(model: str) -> Path:
    repo = "Systran/faster-" + model
    revision = REVISIONS[model]
    for name in ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt"):
        try:
            file = hf_hub_download(repo, name, revision=revision, local_files_only=True)
        except LocalEntryNotFoundError:
            file = hf_hub_download(repo, name, revision=revision)
    return Path(file).absolute().parent


if __name__ == "__main__":
    print(install(sys.argv[1]))
