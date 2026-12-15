#!/usr/bin/env bash
# Install maintained packages into pi's user-scope settings
# (~/.pi/agent/settings.json). The packages have no runtime dependencies, so
# a plain clone works without npm install.
#
# Default: npm for published packages, this checkout for `private` ones (pi
# stores a local path relative to the settings file, so the clone may live
# anywhere but must stay). --checkout uses this clone for the same packages.
# npm sources already declared in settings.json are installed from
# agent/npm/package-lock.json instead of `pi install` (see install-common.sh).
set -euo pipefail
cd "$(dirname "$0")"
source "$PWD/install-common.sh"

usage() {
	cat <<EOF
usage: $0 [--checkout] [-n]
  Installs maintained packages only. Skips pi-transcribe in both modes.
  (default)   published packages from npm, private ones from ./packages/<name>
  --checkout  install maintained packages from this checkout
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
DRY=$dry FAILED=0 LOCKED=0

total=0 failed=0
for dir in packages/*; do
	[[ -f "$dir/package.json" ]] || continue
	name=${dir##*/}
	[[ $name == pi-transcribe ]] && continue
	if [[ $mode == npm ]] && ! grep -q '"private": *true' "$dir/package.json"; then
		src="npm:$name"
	else
		src="./$dir"
	fi
	total=$((total + 1))
	install_pkg "$src" "$name"
done
install_locked
echo "done: $total package(s), $LOCKED from lockfile, $failed failed"
exit $((failed > 0))
