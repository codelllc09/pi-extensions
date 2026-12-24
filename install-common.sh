#!/usr/bin/env bash
# Shared by install-these-pkgs.sh / install-recommended-pkgs.sh (source it, do not run).
#
# Rule: an npm source already declared in settings.json is NOT passed to `pi install` —
# pi resolves @latest and rewrites agent/npm/package.json + package-lock.json, which
# defeats the lockfile. Declared packages are installed once, at the end, by a bare
# `npm install` inside agent/npm (lock-pinned). Undeclared sources still go through
# `pi install` so they get added to settings.json; local-path sources always do
# (idempotent for existing entries, no npm involved).

agent_dir() { realpath -m "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"; }

# Use Bash's build target. OSTYPE and installer variables can be inherited.
run_installer_python() {
	case "${BASH_VERSINFO[5]}" in
		*-msys*|*-cygwin*) python "$@" ;;
		*) python3 "$@" ;;
	esac
}

# locked <source>: exit 0 if settings.json declares it AND agent/npm/package.json
# lists it (i.e. the lockfile can install it). Declared-but-unlocked sources
# fall through to `pi install` so they get added to package.json + lock.
locked() {
	run_installer_python - "$(agent_dir)/settings.json" "$(agent_dir)/npm/package.json" "$1" <<'PY'
import json, sys
settings, pkgjson, src = sys.argv[1:4]
try:
    pk = json.load(open(settings, encoding="utf-8")).get("packages", [])
    deps = json.load(open(pkgjson, encoding="utf-8")).get("dependencies", {})
except Exception:
    sys.exit(1)
if not any((e["source"] if isinstance(e, dict) else e) == src for e in pk):
    sys.exit(1)
name = src[4:]  # strip npm:
if name.startswith("@"):
    name = "@" + name[1:].split("@")[0]
else:
    name = name.split("@")[0]
sys.exit(0 if name in deps else 1)
PY
}

# install_pkg <source> <label>
install_pkg() {
	local src="$1" label="${2:-$1}"
	if [[ $src == npm:* ]] && locked "$src"; then
		echo "locked: $src (installed from package-lock.json)"
		LOCKED=$((LOCKED + 1))
		return 0
	fi
	echo "pi install $src"
	[[ $DRY == 1 ]] && return 0
	pi install "$src" || { echo "FAILED: $label" >&2; FAILED=$((FAILED + 1)); }
}

# install_locked: one bare `npm install` for everything already declared
install_locked() {
	[[ $LOCKED -gt 0 ]] || return 0
	local root
	root="$(agent_dir)/npm"
	echo "npm install --prefix $root (lock-pinned)"
	[[ $DRY == 1 ]] && return 0
	if [[ ! -f "$root/package.json" ]]; then
		echo "no $root/package.json; start pi once to install the declared packages" >&2
		return 0
	fi
	command -v npm >/dev/null || { echo "npm not found in PATH" >&2; FAILED=$((FAILED + 1)); return 0; }
	# same flags pi uses for npm, so the lock is applied without solving pi's host-provided peers
	npm install --prefix "$root" --legacy-peer-deps --no-audit --no-fund || FAILED=$((FAILED + 1))
}
