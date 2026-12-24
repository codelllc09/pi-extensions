#!/usr/bin/env bash
# Shared by install-these-pkgs.sh / install-recommended-pkgs.sh (source it, do not run).
#
# Match npm sources by name, as Pi does. Install declared dependencies once
# via the agent lockfile. When restoring a missing dependency, pass the full
# configured source to Pi so adding the bare name cannot erase a version.

agent_dir() { realpath -m "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"; }

# Use Bash's build target. OSTYPE and installer variables can be inherited.
run_installer_python() {
	case "${BASH_VERSINFO[5]}" in
		*-msys*|*-cygwin*) python "$@" ;;
		*) python3 "$@" ;;
	esac
}

# Return the exact pin to verify on success, or the full source to install
# for a missing declaration or dependency (exit 3). Errors never permit upgrades.
LOCKED_PINS=()
locked() {
	local root
	if ! root=$(agent_dir) || [[ -z $root ]]; then return 1; fi
	run_installer_python - "$root/settings.json" "$root/npm/package.json" "$1" <<'PY'
import json, re, sys

def exact(spec):
    # Leave ranges and tags to npm. Build metadata does not affect equality.
    match = re.fullmatch(
        r"v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)(?:\+[0-9A-Za-z.-]+)?", spec.strip()
    )
    return match.group(1) if match else None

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
    # Both installers request bare names, including npm:@scope/name.
    matches = set()
    for entry in packages:
        source = entry["source"] if isinstance(entry, dict) else entry
        if not isinstance(source, str):
            raise ValueError("expected a package source")
        if source == src or source.startswith(src + "@"):
            matches.add(source)
    if matches:
        deps = read(pkgjson).get("dependencies", {})
        if not isinstance(deps, dict):
            raise ValueError("expected a dependencies object")
        name = src[4:]
        if name in deps:
            if not isinstance(deps[name], str):
                raise ValueError("expected an npm dependency specifier")
            pins = {exact(source[len(src) + 1:]) for source in matches} - {None}
            declared = exact(deps[name])
            if len(pins) > 1:
                raise ValueError("conflicting npm versions in settings.json")
            if pins and declared and declared not in pins:
                raise ValueError(f"conflicting npm versions: settings.json pins {pins.pop()}, package.json declares {declared}")
            if pins:
                sys.stdout.write(f"{name}@{pins.pop()}")
            sys.exit(0)
        if len(matches) > 1:
            raise ValueError("conflicting npm versions")
        src = matches.pop()
    sys.stdout.write(src)
    sys.exit(3)
except (OSError, ValueError, AttributeError, KeyError) as error:
    sys.exit(f"Cannot check {src}: {error}")
PY
}

# install_pkg <source> <label>
install_pkg() {
	local src="$1" label="${2:-$1}" configured
	if [[ $src == npm:* ]]; then
		if configured=$(locked "$src"); then
			if [[ -n $configured ]]; then LOCKED_PINS+=("$configured"); fi
			echo "locked: $src (using package-lock.json)"
			LOCKED=$((LOCKED + 1))
			return 0
		elif [[ $? != 3 || -z $configured ]]; then
			echo "FAILED: cannot check lock for $label" >&2
			FAILED=$((FAILED + 1))
			return 0
		fi
		src=$configured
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
	if ! npm install --prefix "$root" --legacy-peer-deps --no-audit --no-fund; then
		FAILED=$((FAILED + 1))
		return 0
	fi
	# A manifest range can install a different release from the exact Pi pin.
	[[ ${#LOCKED_PINS[@]} -gt 0 ]] || return 0
	run_installer_python - "$root/node_modules" "${LOCKED_PINS[@]}" <<'PY' || FAILED=$((FAILED + 1))
import json, sys
from pathlib import Path

failed = False
for pin in sys.argv[2:]:
    name, _, expected = pin.rpartition("@")
    try:
        path = Path(sys.argv[1]) / name / "package.json"
        installed = json.loads(path.read_text(encoding="utf-8-sig"))["version"]
        if installed.strip().partition("+")[0] in (expected, "v" + expected):
            continue
        reason = f"found {installed}"
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        reason = str(error)
    print(f"FAILED: expected {pin}, {reason}", file=sys.stderr)
    failed = True
sys.exit(int(failed))
PY
}
