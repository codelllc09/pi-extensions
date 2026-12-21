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
	@narumitw/pi-usage
	@juicesharp/rpiv-ask-user-question
	cc-safety-net
)

for pkg in "${pkgs[@]}"; do
	install_pkg "npm:$pkg" "$pkg"
done
install_locked
if [[ $DRY == 0 && $FAILED == 0 ]]; then
	# Use pi's settings lock and preserve any filters already chosen by the user.
	node --input-type=commonjs - "$(agent_dir)/settings.json" <<'JS' || FAILED=$((FAILED + 1))
const { mkdirSync, readFileSync, rmdirSync, writeFileSync } = require("node:fs");
const file = process.argv[2];
const lock = file + ".lock";
const exclude = "!skills/council-mode/**";
mkdirSync(lock);
try {
	const settings = JSON.parse(readFileSync(file, "utf8"));
	let changed = false;
	for (const [i, entry] of (settings.packages ?? []).entries()) {
		const pkg = typeof entry === "string" ? { source: entry } : entry;
		if (pkg.source !== "npm:pi-subagents" || pkg.skills?.includes(exclude)) continue;
		settings.packages[i] = { ...pkg, skills: [...(pkg.skills ?? []), exclude] };
		changed = true;
	}
	if (changed) writeFileSync(file, JSON.stringify(settings, null, 2));
} finally {
	rmdirSync(lock);
}
JS
fi
echo "done: ${#pkgs[@]} package(s), $LOCKED from lockfile, $FAILED failed"
exit $((FAILED > 0))
