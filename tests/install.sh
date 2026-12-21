#!/usr/bin/env bash
# Exercise both installers without contacting a registry or touching real settings.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
checkout="$scratch/clone with spaces"
export HOME="$scratch/home" PI_CODING_AGENT_DIR="$scratch/test agent"
export PATH="$scratch/bin:$PATH" calls="$scratch/calls"
mkdir -p "$scratch/bin" "$PI_CODING_AGENT_DIR/npm" "$checkout/packages/"{a,b}
cp install-*.sh "$checkout/"
echo '{}' > "$checkout/packages/a/package.json"
echo '{"private": true}' > "$checkout/packages/b/package.json"
cat > "$scratch/bin/pi" <<'STUB'
#!/usr/bin/env bash
echo "pi $*" >> "$calls"
exit "${PI_RC:-0}"
STUB
cat > "$scratch/bin/npm" <<'STUB'
#!/usr/bin/env bash
echo "npm $*" >> "$calls"
exit "${NPM_RC:-0}"
STUB
cat > "$scratch/bin/python3" <<'STUB'
#!/usr/bin/env bash
echo "unexpected python3" >> "$calls"
exit 127
STUB
chmod +x "$scratch/bin/"*
for cmd in pi npm python3; do
	[[ $(command -v "$cmd") == "$scratch/bin/$cmd" ]] || exit 1
done

run() {
	local expected=$1 script=$2 rc=0
	shift 2
	: > "$calls"
	output=$(bash "$checkout/install-$script-pkgs.sh" "$@" 2>&1) || rc=$?
	echo "$script (expected exit $expected) ${output##*$'\n'}"
	[[ $rc == "$expected" ]] || { echo "expected exit $expected, got $rc: $output" >&2; exit 1; }
}

PI_RC=32 run 1 these --checkout
[[ $output == *'2 failed' && $(wc -l < "$calls") -eq 2 ]]
run 0 these --checkout -n
[[ ! -s $calls && $output == *'0 failed' ]]

settings="$PI_CODING_AGENT_DIR/settings.json"
echo '{"packages":[{"source":"npm:a"}]}' > "$settings"
echo '{"dependencies":{"a":"1.0.0"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
run 0 these
[[ $output == *'1 from lockfile, 0 failed' ]]
[[ $(grep -c '^npm install --prefix ' "$calls") == 1 ]]
[[ $(grep -v '^npm ' "$calls") == 'pi install ./packages/b' ]]
NPM_RC=2 run 1 these
[[ $output == *'1 from lockfile, 1 failed' ]]
echo '{invalid' > "$settings"
run 1 these
[[ $(cat "$calls") == 'pi install ./packages/b' ]]

echo '{"packages":[{"source":"npm:pi-subagents","skills":["custom/**"]},"npm:@narumitw/pi-usage"]}' > "$settings"
echo '{"dependencies":{"@narumitw/pi-usage":"1.0.0"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
original=$(cat "$settings")
PI_RC=32 run 1 recommended
[[ $output == *'1 from lockfile,'* && $output != *'0 failed' ]]
[[ $(cat "$settings") == "$original" ]]
mkdir "$settings.lock"
run 1 recommended
[[ $(cat "$settings") == "$original" ]]
rmdir "$settings.lock"
run 0 recommended
[[ $(cat "$calls") != *python3* && $(cat "$calls") != *'pi install npm:@narumitw/pi-usage'* ]]
grep -Fq 'custom/**' "$settings"
grep -Fq '!skills/council-mode/**' "$settings"
[[ ! -e $settings.lock ]]
original=$(cat "$settings")
run 0 recommended
[[ $(cat "$settings") == "$original" ]]
echo "Installer tests passed"
