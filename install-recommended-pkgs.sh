#!/usr/bin/env bash
# Install the third-party packages listed under "Recommended third-party
# packages" in README.md (keep both lists in sync) into pi's user-scope
# settings (~/.pi/agent/settings.json). Sources already declared there are
# installed from agent/npm/package-lock.json instead (see install-common.sh).
set -euo pipefail
source "$(cd "$(dirname "$0")" && pwd)/install-common.sh"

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
DRY=$dry FAILED=0 LOCKED=0

pkgs=(
	pi-web-access
	pi-mcp-adapter
	pi-subagents
	@avifen/computer-use-linux
	pi-cc-extensions
	pi-cc-steer
	pi-session-switch
	@howaboua/pi-live-voice
	@narumitw/pi-usage
	@juicesharp/rpiv-ask-user-question
	cc-safety-net
)

failed=0
for pkg in "${pkgs[@]}"; do
	install_pkg "npm:$pkg" "$pkg"
done
install_locked
if [[ $dry == 0 && $failed == 0 ]]; then
	run_installer_python - "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/settings.json" <<'PY'
import json, sys
p = sys.argv[1]; s = json.load(open(p, encoding="utf-8")); pk = s.get("packages", [])
changed = False
for i, e in enumerate(pk):
    src = e["source"] if isinstance(e, dict) else e
    if src == "npm:pi-subagents" and not (isinstance(e, dict) and e.get("skills") == ["!skills/council-mode/**"]):
        pk[i] = {"source": src, "skills": ["!skills/council-mode/**"]}; changed = True
if changed:  # pi 自己写 settings.json 不带末尾换行，这里保持一致，避免无意义的 diff
    open(p, "w", encoding="utf-8").write(json.dumps(s, ensure_ascii=False, indent=2))
PY
fi
echo "done: ${#pkgs[@]} package(s), $LOCKED from lockfile, $failed failed"
exit $((failed > 0))
