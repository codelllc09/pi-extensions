#!/usr/bin/env bash
# Retain the original entry point for Linux and Git Bash.
set -euo pipefail
exec uv run --managed-python "$(dirname "$0")/setup.py" "$@"
