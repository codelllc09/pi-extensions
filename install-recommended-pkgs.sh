#!/usr/bin/env bash
# Install the third-party packages listed under "Recommended third-party
# packages" in README.md (keep both lists in sync) into pi's user-scope
# settings (~/.pi/agent/settings.json).
set -euo pipefail

usage() {
	cat <<EOF
usage: $0 [-n]
  -n   print the commands without running them
EOF
}

dry=0
for arg in "$@"; do
	case "$arg" in
		-n | --dry-run) dry=1 ;;
		-h | --help) usage; exit 0 ;;
		*) echo "unknown option: $arg" >&2; usage >&2; exit 2 ;;
	esac
done
command -v pi >/dev/null || { echo "pi not found in PATH; install pi first" >&2; exit 1; }

pkgs=(
	pi-web-access
	pi-mcp-adapter
	pi-subagents
	@agent-sh/computer-use-linux
	pi-cc-extensions
	pi-cc-steer
	@narumitw/pi-usage
	@juicesharp/rpiv-ask-user-question
	cc-safety-net
)

failed=0
for pkg in "${pkgs[@]}"; do
	echo "pi install npm:$pkg"
	if [[ $dry == 0 ]]; then
		pi install "npm:$pkg" || { echo "FAILED: $pkg" >&2; failed=$((failed + 1)); }
	fi
done
echo "done: ${#pkgs[@]} package(s), $failed failed"
exit $((failed > 0))
