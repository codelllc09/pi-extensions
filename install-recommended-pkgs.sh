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

for pkg in "${pkgs[@]}"; do
	install_pkg "npm:$pkg" "$pkg"
done
install_locked
if [[ $dry == 0 && $FAILED == 0 ]]; then
	run_installer_python - "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/settings.json" <<'PY'
import codecs, json, os, sys, tempfile, time
from pathlib import Path

# Pi locks the settings path, even when it points to a symlink.
path = Path(sys.argv[1])
lock = Path(str(path) + ".lock")
for attempt in range(10):
    try:
        lock.mkdir()
        break
    except FileExistsError:
        if attempt == 9:
            sys.exit("Pi settings are busy. Retry the installation later.")
        time.sleep(0.02)

try:
    raw = path.read_bytes()
    encoding = "utf-8-sig" if raw.startswith(codecs.BOM_UTF8) else "utf-8"
    settings = json.loads(raw.decode(encoding))
    packages = settings.get("packages", [])
    changed = False
    for i, entry in enumerate(packages):
        package = {"source": entry} if isinstance(entry, str) else entry
        source = package["source"]
        if "skills" in package or not (source == "npm:pi-subagents" or source.startswith("npm:pi-subagents@")):
            continue
        packages[i] = {**package, "skills": ["!skills/council-mode/**"]}
        changed = True

    if changed:
        # Keep symlinks and publish only a complete file in Pi's format.
        target = path.resolve(strict=True)
        content = json.dumps(settings, ensure_ascii=False, indent=2)
        if not os.access(target, os.W_OK):
            sys.exit("Pi settings are read-only.")
        with tempfile.TemporaryDirectory(dir=target.parent) as staging:
            temp = Path(staging) / "settings.json"
            with temp.open("w", encoding=encoding, newline="") as file:
                file.write(content)
            if os.name != "nt":
                temp.chmod(target.stat().st_mode)
            os.replace(temp, target)
finally:
    lock.rmdir()
PY
fi
echo "done: ${#pkgs[@]} package(s), $LOCKED from lockfile, $FAILED failed"
exit $((FAILED > 0))
