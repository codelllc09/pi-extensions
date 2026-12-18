#!/usr/bin/env bash
# Install the offline recognizer next to this extension, never at Pi startup.
set -euo pipefail
cd "$(dirname "$0")"
export UV_PROJECT_ENVIRONMENT="$PWD/.venv"
uv sync --frozen --no-build --managed-python --python 3.14

if [[ -e model ]]; then
    sha256sum --check --status <<'SUMS' && exit 0
68c9c943840f7d9cf3e8a4970ba50f404feb5277f611fa82b7e72267786fa84a  model/model.int8.onnx
6fed8c6c248516f38e7faa19404b57413e8ce259f1cbc1fa4aebc86eac32fdfd  model/tokens.txt
SUMS
    echo "Existing backend/model failed verification. Move it aside and retry." >&2
    exit 1
fi

name=sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01
stage=$(mktemp -d .model.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
curl --fail --location --silent --show-error --retry 3 \
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/$name.tar.bz2" -o "$stage/model.tar.bz2"
(
    cd "$stage"
    echo 'b3b309f7ce4a737195fcc6963ea19b0653a7d3401580af5ae0d3e284cbb71f0b  model.tar.bz2' | sha256sum -c -
    tar -xjf model.tar.bz2 "./$name/model.int8.onnx" "./$name/tokens.txt"
)
mv -T "$stage/$name" model
