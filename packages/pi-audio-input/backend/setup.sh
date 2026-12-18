#!/usr/bin/env bash
# Install offline models next to this extension, never at Pi startup.
set -euo pipefail
cd "$(dirname "$0")"
extras=()
if [[ -L model/whisper-small || -L model/whisper-medium ]]; then
    extras=(--extra whisper)
fi
for name in "$@"; do
    case "$name" in
        --whisper-small|--whisper-medium) extras=(--extra whisper) ;;
        *) echo "Usage: setup.sh [--whisper-small] [--whisper-medium]" >&2; exit 2 ;;
    esac
done
# Serialize setup across the environment sync, model checks and installation.
exec 9< .
flock 9
export UV_PROJECT_ENVIRONMENT="$PWD/.venv"
# Keep optional workers installed when only repairing the default model.
uv sync --frozen --no-build --managed-python --python 3.14 "${extras[@]}"

stage=$(mktemp -d .model.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
release=https://github.com/k2-fsa/sherpa-onnx/releases/download
mkdir -p model

# Keep earlier Zipformer files intact. Install the bilingual weights and tokens as a pair.
verify_asr() (
    cd "$1" || exit 1
    sha256sum --check --status <<'SUMS'
3ef6c19369b912f7caf3cef8e545c5ccd1a33d9d7ec792a46668dc41c4b229ec  model.int8.onnx
4b2d964e18b9cf139b473003b6698fb2ed9a2a5ec55b93daa677b28f578897aa  tokens.txt
SUMS
)
if [[ ! -e model/paraformer-small ]]; then
    name=sherpa-onnx-paraformer-zh-small-2024-03-09
    curl --fail --location --silent --show-error --retry 3 \
        "$release/asr-models/$name.tar.bz2" -o "$stage/model.tar.bz2"
    (
        cd "$stage"
        echo 'da92b3db5218c5be53aad53e57d1b6e63e7fc98a0e054fbdd6dbe18e9c6b1450  model.tar.bz2' | sha256sum -c -
        tar -xjf model.tar.bz2 "$name/model.int8.onnx" "$name/tokens.txt"
        verify_asr "$name"
    )
    mv -T "$stage/$name" model/paraformer-small
elif ! verify_asr model/paraformer-small; then
    echo "Existing backend/model/paraformer-small failed verification. Move it aside and retry." >&2
    exit 1
fi

# Verify the denoiser independently so an upgrade can reuse it.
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

for name in "$@"; do
    id=${name#--}
    snapshot=$(.venv/bin/python -I -B setup_whisper.py "$id")
    ln -s "$snapshot" "$stage/$id"
    mv -T "$stage/$id" "model/$id"
    echo "$id ready"
done
