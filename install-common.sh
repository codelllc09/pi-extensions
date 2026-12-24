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

# Only an absent declaration or dependency (exit 3) permits a fresh install.
# A broken lock check must not silently resolve a pinned package to latest.
locked() {
	local root
	if ! root=$(agent_dir) || [[ -z $root ]]; then return 1; fi
	run_installer_python - "$root/settings.json" "$root/npm/package.json" "$1" <<'PY'
import json, sys

def read(path):
    try:
        with open(path, encoding="utf-8-sig") as file:
            return json.load(file)
    except FileNotFoundError:
        return {}

settings, pkgjson, src = sys.argv[1:4]
try:
    packages = read(settings).get("packages", [])
    if not isinstance(packages, list):
        raise ValueError("expected a packages list")
    if not any((e["source"] if isinstance(e, dict) else e) == src for e in packages):
        sys.exit(3)
    deps = read(pkgjson).get("dependencies", {})
    if not isinstance(deps, dict):
        raise ValueError("expected a dependencies object")
except (OSError, ValueError, AttributeError, KeyError) as error:
    sys.exit(f"Cannot check {src}: {error}")
name = src[4:]  # strip npm:
if name.startswith("@"):
    name = "@" + name[1:].split("@")[0]
else:
    name = name.split("@")[0]
sys.exit(0 if name in deps else 3)
PY
}

# install_pkg <source> <label>
install_pkg() {
	local src="$1" label="${2:-$1}"
	if [[ $src == npm:* ]]; then
		if locked "$src"; then
			echo "locked: $src (installed from package-lock.json)"
			LOCKED=$((LOCKED + 1))
			return 0
		elif [[ $? != 3 ]]; then
			echo "FAILED: cannot check lock for $label" >&2
			FAILED=$((FAILED + 1))
			return 0
		fi
	fi
	echo "pi install $src"
	[[ $DRY == 1 ]] && return 0
	pi install "$src" || { echo "FAILED: $label" >&2; FAILED=$((FAILED + 1)); }
}

# install_locked: one bare `npm install` for everything already declared
install_locked() {
	[[ $LOCKED -gt 0 ]] || return 0
	local root
	if ! root=$(agent_dir) || [[ -z $root ]]; then
		echo "FAILED: cannot resolve the Pi agent directory" >&2
		FAILED=$((FAILED + 1))
		return 0
	fi
	root="$root/npm"
	echo "npm install --prefix $root (lock-pinned)"
	[[ $DRY == 1 ]] && return 0
	if [[ ! -f "$root/package.json" ]]; then
		echo "no $root/package.json; start pi once to install the declared packages" >&2
		FAILED=$((FAILED + 1))
		return 0
	fi
	command -v npm >/dev/null || { echo "npm not found in PATH" >&2; FAILED=$((FAILED + 1)); return 0; }
	# same flags pi uses for npm, so the lock is applied without solving pi's host-provided peers
	npm install --prefix "$root" --legacy-peer-deps --no-audit --no-fund || FAILED=$((FAILED + 1))
}
