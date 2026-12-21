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

# Only a missing declaration or dependency (exit 3) falls through to pi install.
# Treat unreadable settings as an error to avoid resolving @latest by mistake.
locked() {
	node --input-type=commonjs - "$(agent_dir)" "$1" <<'JS'
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const [dir, source] = process.argv.slice(2);
function read(file) {
	try {
		return JSON.parse(readFileSync(join(dir, file), "utf8"));
	} catch (err) {
		if (err.code === "ENOENT") return {};
		throw new Error("Cannot read " + file + ": " + (err.code ?? "invalid JSON"));
	}
}
const packages = read("settings.json").packages ?? [];
const declared = packages.some(entry => (entry.source ?? entry) === source);
const name = source.slice(4).replace(/(.+)@[^@]*$/, "$1");
const locked = declared && Object.hasOwn(read("npm/package.json").dependencies ?? {}, name);
process.exitCode = locked ? 0 : 3;
JS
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
	root="$(agent_dir)/npm"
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
