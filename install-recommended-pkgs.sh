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
# pi-subagents 自带 council-mode skill，默认不启用：settings 里该条目加 skills 排除（pi install 不支持带字段）
if [[ $dry == 0 && $failed == 0 ]]; then
	python3 - "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/settings.json" <<'PY'
import json, sys
p = sys.argv[1]; s = json.load(open(p, encoding="utf-8")); pk = s.get("packages", [])
for i, e in enumerate(pk):
    src = e["source"] if isinstance(e, dict) else e
    if src == "npm:pi-subagents" and not (isinstance(e, dict) and e.get("skills") == ["!skills/council-mode/**"]):
        pk[i] = {"source": src, "skills": ["!skills/council-mode/**"]}
json.dump(s, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=2); open(p, "a").write("\n")
PY
fi
echo "done: ${#pkgs[@]} package(s), $failed failed"
exit $((failed > 0))
