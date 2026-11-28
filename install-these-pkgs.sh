#!/usr/bin/env bash
# Install every package under packages/ into pi's user-scope settings
# (~/.pi/agent/settings.json). The packages have no runtime dependencies, so
# a plain clone works without npm install.
#
# Default: npm for published packages, this checkout for `private` ones (pi
# stores a local path relative to the settings file, so the clone may live
# anywhere but must stay). --checkout installs all of them from here.
set -euo pipefail
cd "$(dirname "$0")"

usage() {
	cat <<EOF
usage: $0 [--checkout] [-n]
  (default)   published packages from npm, private ones from ./packages/<name>
  --checkout  install all from this checkout
  -n          print the commands without running them
EOF
}

mode=npm dry=0
for arg in "$@"; do
	case "$arg" in
		--checkout) mode=checkout ;;
		-n | --dry-run) dry=1 ;;
		-h | --help) usage; exit 0 ;;
		*) echo "unknown option: $arg" >&2; usage >&2; exit 2 ;;
	esac
done
command -v pi >/dev/null || { echo "pi not found in PATH; install pi first" >&2; exit 1; }

total=0 failed=0
for dir in packages/*/; do
	name=$(basename "$dir")
	if [[ $mode == npm ]] && ! grep -q '"private": *true' "$dir/package.json"; then
		src="npm:$name"
	else
		src="./packages/$name"
	fi
	echo "pi install $src"
	total=$((total + 1))
	if [[ $dry == 0 ]]; then
		pi install "$src" || { echo "FAILED: $name" >&2; failed=$((failed + 1)); }
	fi
done
echo "done: $total package(s), $failed failed"
exit $((failed > 0))
