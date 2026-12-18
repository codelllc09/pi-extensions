#!/usr/bin/env bash
# Install both offline models next to this extension, never at Pi startup.
set -euo pipefail
cd "$(dirname "$0")"
# Serialize setup across the environment sync, model checks and installation.
exec 9< .
flock 9
export UV_PROJECT_ENVIRONMENT="$PWD/.venv"
uv sync --frozen --no-build --managed-python --python 3.14

stage=$(mktemp -d .model.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
release=https://github.com/k2-fsa/sherpa-onnx/releases/download
if [[ ! -e model ]]; then
    name=sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01
    curl --fail --location --silent --show-error --retry 3 \
        "$release/asr-models/$name.tar.bz2" -o "$stage/model.tar.bz2"
    (
        cd "$stage"
        echo 'b3b309f7ce4a737195fcc6963ea19b0653a7d3401580af5ae0d3e284cbb71f0b  model.tar.bz2' | sha256sum -c -
        tar -xjf model.tar.bz2 "./$name/model.int8.onnx" "./$name/tokens.txt"
    )
    mv -T "$stage/$name" model
fi
if ! sha256sum --check --status <<'SUMS'
68c9c943840f7d9cf3e8a4970ba50f404feb5277f611fa82b7e72267786fa84a  model/model.int8.onnx
6fed8c6c248516f38e7faa19404b57413e8ce259f1cbc1fa4aebc86eac32fdfd  model/tokens.txt
SUMS
then
    echo "Existing backend/model failed verification. Move it aside and retry." >&2
    exit 1
fi

# Existing installations only need the denoiser. Verify before publishing it.
denoiser=dpdfnet8.onnx
digest=2751c1f5a4e849d23a07c675b4c838158b249b42152f10cc318522dd339134f0
if [[ -e model/$denoiser ]]; then
    echo "$digest  model/$denoiser" | sha256sum -c -
else
    curl --fail --location --silent --show-error --retry 3 \
        "$release/speech-enhancement-models/$denoiser" -o "$stage/$denoiser"
    echo "$digest  $stage/$denoiser" | sha256sum -c -
    mv -T "$stage/$denoiser" "model/$denoiser"
fi
