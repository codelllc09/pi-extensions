#!/usr/bin/env bash
# Exercise both installers without contacting a registry or touching real settings.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
checkout="$scratch/clone with spaces 中文"
export HOME="$scratch/home" PI_CODING_AGENT_DIR="$scratch/test agent 中文"
export PATH="$scratch/bin:$PATH" calls="$scratch/calls"
export INSTALL_PYTHON="from parent"
mkdir -p "$scratch/bin" "$PI_CODING_AGENT_DIR/npm" "$checkout/packages/"{a,b}
cp install-*.sh "$checkout/"
echo '{}' > "$checkout/packages/a/package.json"
echo '{"private": true}' > "$checkout/packages/b/package.json"
cat > "$scratch/bin/pi" <<'STUB'
#!/usr/bin/env bash
echo "pi $*" >> "$calls"
[[ ${INSTALL_PYTHON-} == "from parent" ]] || echo "changed INSTALL_PYTHON" >> "$calls"
exit 0
STUB
cat > "$scratch/bin/npm" <<'STUB'
#!/usr/bin/env bash
echo "npm $*" >> "$calls"
[[ ${INSTALL_PYTHON-} == "from parent" ]] || echo "changed INSTALL_PYTHON" >> "$calls"
exit 0
STUB
# Fail if the script picks the wrong interpreter, including a Store alias.
case "$(uname -s)" in
	MINGW*|MSYS*|CYGWIN*) wrong=python3; foreign_os=linux-gnu ;;
	*) wrong=python; foreign_os=msys ;;
esac
cat > "$scratch/bin/$wrong" <<'STUB'
#!/usr/bin/env bash
echo "wrong interpreter" >> "$calls"
exit 127
STUB
chmod +x "$scratch/bin/"*
for cmd in pi npm "$wrong"; do
	[[ $(command -v "$cmd") == "$scratch/bin/$cmd" ]] || exit 1
done

run() {
	local script=$1
	shift
	: > "$calls"
	output=$(bash "$checkout/install-$script-pkgs.sh" "$@")
	if grep -E '^(changed INSTALL_PYTHON|wrong interpreter)$' "$calls" >&2; then return 1; fi
}

run these --checkout -n
[[ ! -s $calls ]]
run these --checkout
[[ $(grep -c '^pi install ./packages/' "$calls") == 2 ]]

settings="$PI_CODING_AGENT_DIR/settings.json"
echo '{"packages":[{"source":"npm:a"}]}' > "$settings"
echo '{"dependencies":{"a":"1.0.0"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
run these
[[ $output == *'1 from lockfile, 0 failed' ]]
[[ $(grep -c '^npm install --prefix ' "$calls") == 1 ]]
[[ $(grep -v '^npm ' "$calls") == 'pi install ./packages/b' ]]

echo '{"packages":["npm:pi-subagents","npm:@narumitw/pi-usage"]}' > "$settings"
echo '{"dependencies":{"@narumitw/pi-usage":"1.0.0"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
# An inherited OSTYPE must not change the interpreter for this Bash build.
export OSTYPE="$foreign_os"
run recommended
[[ $(grep -c '^npm install --prefix ' "$calls") == 1 ]]
[[ $(cat "$calls") != *'pi install npm:@narumitw/pi-usage'* ]]
grep -Fq '!skills/council-mode/**' "$settings"
echo "Installer tests passed"
