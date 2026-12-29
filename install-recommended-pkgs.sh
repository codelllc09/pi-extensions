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
	@plannotator/pi-extension
)

for pkg in "${pkgs[@]}"; do
	install_pkg "npm:$pkg" "$pkg"
done
install_locked
if [[ $dry == 0 && $FAILED == 0 ]]; then
	run_installer_python - "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/settings.json" <<'PY'
import codecs, json, os, stat, sys, tempfile, time
from pathlib import Path

# Preserve access controls on the replacement, not just the visible mode.
def prepare_access(target, temp, original):
    if os.name == "nt":
        return  # ReplaceFileW merges the original DACL at publication.
    staged = temp.stat()
    if (staged.st_uid, staged.st_gid) != (original.st_uid, original.st_gid):
        os.chown(temp, original.st_uid, original.st_gid)
    temp.chmod(original.st_mode)
    if sys.platform == "linux":
        # With an extended ACL the group bits are its mask, not group access.
        acl = "system.posix_acl_access"
        if acl in os.listxattr(target):
            os.setxattr(temp, acl, os.getxattr(target, acl))
        elif acl in os.listxattr(temp):
            os.removexattr(temp, acl)

def publish(temp, target, backup):
    if os.name != "nt":
        os.replace(temp, target)
        return
    import ctypes
    replace = ctypes.WinDLL("kernel32", use_last_error=True).ReplaceFileW
    # Do not ignore ACL merge errors. Recover the original if Windows moved
    # it aside before reporting a failure.
    if not replace(str(target), str(temp), str(backup), 0, None, None):
        error = ctypes.WinError(ctypes.get_last_error())
        if backup.exists():
            backup.rename(target)
        raise error
    backup.unlink()

# Pi locks the settings path, even when it points to a symlink.
path = Path(sys.argv[1])
lock = Path(str(path) + ".lock")
# Pi uses proper-lockfile's ten-second lease. Keep our critical section
# short and recheck the directory identity before publishing or releasing.
STALE_SECONDS = 10

def lock_state():
    try:
        info = lock.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISDIR(info.st_mode):
        sys.exit("Invalid Pi settings lock.")
    return info.st_dev, info.st_ino, info.st_mtime_ns

def acquire():
    for attempt in range(10):
        started = time.monotonic()
        try:
            lock.mkdir()
        except FileExistsError:
            previous = lock_state()
            if previous is None:
                continue
            if previous[2] < time.time_ns() - STALE_SECONDS * 10**9:
                # Recover only the same stale, empty directory.
                if lock_state() == previous:
                    try:
                        lock.rmdir()
                    except FileNotFoundError:
                        pass
                continue
            if attempt < 9:
                time.sleep(0.02)
            continue
        token = lock_state()
        if token and time.monotonic() - started < STALE_SECONDS:
            return token, started
        break
    sys.exit("Pi settings are busy. Retry the installation later.")

def check_update():
    current = target.stat()
    if (path.resolve(strict=True) != target or not os.path.samestat(original, current)
            or current.st_ctime_ns != original.st_ctime_ns or current.st_nlink != original.st_nlink
            or target.read_bytes() != raw):
        sys.exit("Pi settings changed. Retry the installation later.")
    if (lock_state() != owner or time.monotonic() - started >= STALE_SECONDS - 1
            or time.time_ns() - owner[2] >= (STALE_SECONDS - 1) * 10**9):
        sys.exit("Pi settings lock changed. Retry the installation later.")

owner, started = acquire()
try:
    target = path.resolve(strict=True)
    original = target.stat()
    raw = target.read_bytes()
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
        content = json.dumps(settings, ensure_ascii=False, indent=2)
        if not os.access(target, os.W_OK):
            sys.exit("Pi settings are read-only.")
        if original.st_nlink > 1:
            sys.exit("Pi settings have multiple hard links. Update the skill filter manually.")
        staging = Path(tempfile.mkdtemp(dir=target.parent))
        temp = staging / "settings.json"
        backup = staging / "original.json"
        try:
            with temp.open("w", encoding=encoding, newline="") as file:
                file.write(content)
            prepare_access(target, temp, original)
            check_update()
            publish(temp, target, backup)
        finally:
            temp.unlink(missing_ok=True)
            if not backup.exists():  # Retain the original if recovery itself failed.
                staging.rmdir()
finally:
    if lock_state() == owner:
        lock.rmdir()
PY
fi
echo "done: ${#pkgs[@]} package(s), $LOCKED from lockfile, $FAILED failed"
exit $((FAILED > 0))
