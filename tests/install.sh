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
exit "${INSTALL_TEST_PI_RC:-0}"
STUB
cat > "$scratch/bin/npm" <<'STUB'
#!/usr/bin/env bash
echo "npm $*" >> "$calls"
[[ ${INSTALL_PYTHON-} == "from parent" ]] || echo "changed INSTALL_PYTHON" >> "$calls"
exit "${INSTALL_TEST_NPM_RC:-0}"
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

# The entry points must propagate failures after attempting the remaining packages.
expect_failure() {
	local script=$1 rc=0
	shift
	: > "$calls"
	output=$(bash "$checkout/install-$script-pkgs.sh" "$@" 2>&1) || rc=$?
	if [[ $rc != 1 || $output == *', 0 failed' ]]; then
		echo "$script returned $rc: $output" >&2
		exit 1
	fi
}

INSTALL_TEST_PI_RC=32 expect_failure these --checkout
[[ $output == *'2 failed' && $(wc -l < "$calls") -eq 2 ]]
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

# An unresolved agent path must never turn a pinned package into a fresh install.
cat > "$scratch/bin/realpath" <<'STUB'
#!/usr/bin/env bash
exit 3
STUB
chmod +x "$scratch/bin/realpath"
expect_failure these
[[ $output == *'1 failed' && $(cat "$calls") == 'pi install ./packages/b' ]]
(
	source "$checkout/install-common.sh"
	LOCKED=1 FAILED=0 DRY=1
	install_locked
	[[ $FAILED == 1 ]]
) 2> "$scratch/agent-path.log"
grep -Fq 'cannot resolve the Pi agent directory' "$scratch/agent-path.log"
rm "$scratch/bin/realpath"

INSTALL_TEST_NPM_RC=42 expect_failure these
[[ $output == *'1 from lockfile, 1 failed' ]]
INSTALL_TEST_PI_RC=32 INSTALL_TEST_NPM_RC=42 expect_failure these
[[ $output == *'1 from lockfile, 2 failed' ]]

# Missing files are normal on first install. Unreadable metadata must never
# fall through to a fresh pi install of a potentially pinned npm package.
echo '{invalid' > "$settings"
expect_failure these
[[ $output == *'1 failed' && $(cat "$calls") == 'pi install ./packages/b' ]]
echo '{"packages":["npm:a"]}' > "$settings"
echo '{invalid' > "$PI_CODING_AGENT_DIR/npm/package.json"
expect_failure these
[[ $output == *'1 failed' && $(cat "$calls") == 'pi install ./packages/b' ]]

echo '{"packages":["npm:pi-subagents","npm:@narumitw/pi-usage"]}' > "$settings"
echo '{"dependencies":{"@narumitw/pi-usage":"1.0.0"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
original=$(cat "$settings")
INSTALL_TEST_PI_RC=32 expect_failure recommended
[[ $output == *'1 from lockfile,'* && $(cat "$settings") == "$original" ]]
INSTALL_TEST_NPM_RC=42 expect_failure recommended
[[ $output == *'1 from lockfile, 1 failed' && $(cat "$settings") == "$original" ]]
run recommended -n
[[ ! -s $calls && $(cat "$settings") == "$original" ]]

# An inherited OSTYPE must not change the interpreter for this Bash build.
export OSTYPE="$foreign_os"
run recommended
[[ $(grep -c '^npm install --prefix ' "$calls") == 1 ]]
[[ $(cat "$calls") != *'pi install npm:@narumitw/pi-usage'* ]]
grep -Fq '!skills/council-mode/**' "$settings"

# Both Pi and npm accept a UTF-8 BOM. A settings update must keep it.
bom=$'\xef\xbb\xbf'
printf '%s%s\n' "$bom" '{"packages":["npm:a","npm:pi-subagents"]}' > "$settings"
printf '%s%s\n' "$bom" '{"dependencies":{"a":"1.0.0","pi-subagents":"1.0.0"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
run these
[[ $output == *'1 from lockfile, 0 failed' ]]
[[ $(grep -v '^npm ' "$calls") == 'pi install ./packages/b' ]]
run recommended
[[ $output == *'1 from lockfile, 0 failed' && $(cat "$calls") != *'pi install npm:pi-subagents'* ]]
[[ $(cat "$settings") == "$bom{"* ]]
grep -Fq '!skills/council-mode/**' "$settings"

# Pi matches by npm name. Reinstalling the bare name would erase the version.
cat > "$settings" <<'JSON'
{"packages":["npm:pi-subagents@1.2.3",
  {"source":"npm:@narumitw/pi-usage@^2.0.0","skills":[]},
  "npm:a-longer@5.0.0"]}
JSON
echo '{"dependencies":{"a":"2.0.0","pi-subagents":"1.2.3","@narumitw/pi-usage":"^2.0.0"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
mkdir -p "$PI_CODING_AGENT_DIR/npm/node_modules/pi-subagents"
echo '{"version":"1.2.3"}' > "$PI_CODING_AGENT_DIR/npm/node_modules/pi-subagents/package.json"
run these
grep -Fxq 'pi install npm:a' "$calls"
run recommended
[[ $output == *'2 from lockfile, 0 failed' ]]
if grep -Eq '^pi install npm:(pi-subagents|@narumitw/pi-usage)' "$calls"; then exit 1; fi
grep -Fq '"npm:pi-subagents@1.2.3"' "$settings"
grep -Fq '!skills/council-mode/**' "$settings"
grep -Fq '"npm:@narumitw/pi-usage@^2.0.0"' "$settings"

# A missing dependency must be restored with its configured version.
echo '{"dependencies":{}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
cp "$settings" "$scratch/pinned.json"
run recommended
grep -Fxq 'pi install npm:pi-subagents@1.2.3' "$calls"
grep -Fxq 'pi install npm:@narumitw/pi-usage@^2.0.0' "$calls"
cmp "$settings" "$scratch/pinned.json"

# Do not pick an arbitrary version when the manifest cannot disambiguate.
echo '{"packages":["npm:a@1.2.3","npm:a@2.0.0"]}' > "$settings"
expect_failure these
[[ $output == *'conflicting npm versions'* && $(cat "$calls") == 'pi install ./packages/b' ]]

# Two exact settings pins still conflict when the manifest names one of them.
echo '{"dependencies":{"a":"1.2.3"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
expect_failure these
[[ $output == *'conflicting npm versions in settings.json'* && $(cat "$calls") == 'pi install ./packages/b' ]]

# Conflicting exact versions cannot be resolved by installing the manifest.
echo '{"packages":["npm:pi-subagents@1.2.3"]}' > "$settings"
cp "$settings" "$scratch/conflict.json"
echo '{"dependencies":{"pi-subagents":"2.0.0"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
echo '{"packages":{"node_modules/pi-subagents":{"version":"2.0.0"}}}' > "$PI_CODING_AGENT_DIR/npm/package-lock.json"
echo '{"version":"2.0.0"}' > "$PI_CODING_AGENT_DIR/npm/node_modules/pi-subagents/package.json"
expect_failure recommended
[[ $output == *'conflicting npm versions'* && $output == *'1 failed' ]]
if grep -Eq '^npm |^pi install npm:pi-subagents' "$calls"; then exit 1; fi
cmp "$settings" "$scratch/conflict.json"
expect_failure recommended -n
[[ ! -s $calls ]]
rm "$PI_CODING_AGENT_DIR/npm/package-lock.json"

# A range can resolve to a different version. Check what npm actually installed.
echo '{"packages":["npm:a@1.2.3"]}' > "$settings"
echo '{"dependencies":{"a":"^1.2.0"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
mkdir -p "$PI_CODING_AGENT_DIR/npm/node_modules/a"
echo '{"version":"1.2.4"}' > "$PI_CODING_AGENT_DIR/npm/node_modules/a/package.json"
expect_failure these
[[ $output == *'expected a@1.2.3'* && $output == *'1.2.4'* ]]
[[ $(grep -c '^npm install --prefix ' "$calls") == 1 ]]
echo '{"version":"1.2.3"}' > "$PI_CODING_AGENT_DIR/npm/node_modules/a/package.json"
run these
[[ $output == *'1 from lockfile, 0 failed' ]]
rm "$PI_CODING_AGENT_DIR/npm/node_modules/a/package.json"
expect_failure these
[[ $output == *'expected a@1.2.3'* ]]

# Scoped packages and prereleases keep their exact versions. Build labels do not affect precedence.
echo '{"packages":[{"source":"npm:@narumitw/pi-usage@1.2.3-beta.1+build"}]}' > "$settings"
echo '{"dependencies":{"@narumitw/pi-usage":"1.2.3-beta.1"}}' > "$PI_CODING_AGENT_DIR/npm/package.json"
mkdir -p "$PI_CODING_AGENT_DIR/npm/node_modules/@narumitw/pi-usage"
echo '{"version":"1.2.3-beta.1"}' > "$PI_CODING_AGENT_DIR/npm/node_modules/@narumitw/pi-usage/package.json"
run recommended
[[ $output == *'1 from lockfile, 0 failed' ]]
echo '{"version":"1.2.3-beta.2"}' > "$PI_CODING_AGENT_DIR/npm/node_modules/@narumitw/pi-usage/package.json"
expect_failure recommended
[[ $output == *'expected @narumitw/pi-usage@1.2.3-beta.1'* ]]
echo '{"dependencies":{}}' > "$PI_CODING_AGENT_DIR/npm/package.json"

# Explicit filters (including an empty allowlist) belong to the user.
cat > "$settings" <<'JSON'
{"theme":"中文","packages":[
  {"source":"npm:pi-subagents","skills":["custom/**"],"extensions":[]},
  {"source":"npm:pi-subagents","skills":[]},
  {"source":"npm:pi-subagents","prompts":["review"]},
  {"source":"npm:unrelated","skills":["elsewhere"]}
]}
JSON
run recommended
source "$checkout/install-common.sh"
run_installer_python - "$settings" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as file:
    data = json.load(file)
assert data["theme"] == "中文"
assert data["packages"] == [
    {"source": "npm:pi-subagents", "skills": ["custom/**"], "extensions": []},
    {"source": "npm:pi-subagents", "skills": []},
    {"source": "npm:pi-subagents", "prompts": ["review"], "skills": ["!skills/council-mode/**"]},
    {"source": "npm:unrelated", "skills": ["elsewhere"]},
], "installer replaced existing filters"
PY
cp "$settings" "$scratch/first.json"
run recommended
cmp "$settings" "$scratch/first.json"
[[ ! -e $settings.lock ]]

# Respect a concurrent Pi writer. Retrying later must read the new settings.
echo '{"packages":["npm:pi-subagents"]}' > "$settings"
mkdir "$settings.lock"
cp "$settings" "$scratch/before.json"
if bash "$checkout/install-recommended-pkgs.sh" > "$scratch/locked.log" 2>&1; then
	echo "installer ignored Pi settings lock" >&2
	exit 1
fi
cmp "$settings" "$scratch/before.json"
echo '{"packages":[{"source":"npm:pi-subagents","skills":["chosen"]}]}' > "$settings"
rmdir "$settings.lock"
cp "$settings" "$scratch/after.json"
run recommended
cmp "$settings" "$scratch/after.json"
[[ ! -e $settings.lock ]]
# A replacement must preserve access rules, including explicit ACL entries.
echo '{"packages":["npm:pi-subagents"]}' > "$settings"
if [[ $(uname -s) == Linux ]] && command -v setfacl >/dev/null && command -v getfacl >/dev/null; then
	chmod 600 "$settings"
	if setfacl -m u:65534:r-- "$settings"; then
		getfacl -pcn "$settings" > "$scratch/before.acl"
		run recommended
		getfacl -pcn "$settings" > "$scratch/after.acl"
		diff -u "$scratch/before.acl" "$scratch/after.acl"
		grep -Fq '!skills/council-mode/**' "$settings"
	fi
elif [[ $wrong == python3 ]]; then
	export INSTALL_TEST_SETTINGS
	INSTALL_TEST_SETTINGS=$(cygpath -w "$settings")
	acl() {
		powershell.exe -NoProfile -NonInteractive -Command '
			$ErrorActionPreference = "Stop"
			$acl = [IO.File]::GetAccessControl($env:INSTALL_TEST_SETTINGS)
			$acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)'
	}
	powershell.exe -NoProfile -NonInteractive -Command '
		$ErrorActionPreference = "Stop"
		$acl = [IO.File]::GetAccessControl($env:INSTALL_TEST_SETTINGS)
		$acl.SetAccessRuleProtection($true, $true)
		[IO.File]::SetAccessControl($env:INSTALL_TEST_SETTINGS, $acl)'
	acl > "$scratch/before.acl"
	run recommended
	acl > "$scratch/after.acl"
	cmp "$scratch/before.acl" "$scratch/after.acl"
	grep -Fq '!skills/council-mode/**' "$settings"
fi

# Replacing one name of a hard-linked file would split the user's settings.
echo '{"packages":["npm:pi-subagents"]}' > "$settings"
run_installer_python - "$settings" "$scratch/linked.json" <<'PY'
import os, sys
os.link(*sys.argv[1:])
PY
if bash "$checkout/install-recommended-pkgs.sh" > "$scratch/linked.log" 2>&1; then
	echo "installer split hard-linked settings" >&2
	exit 1
fi
grep -Fq 'hard link' "$scratch/linked.log"
cmp "$settings" "$scratch/linked.json"
[[ ! -e $settings.lock ]]
rm "$scratch/linked.json"

# Simulate another writer between reading and staging without a timing race.
mkdir "$scratch/injection"
cat > "$scratch/injection/sitecustomize.py" <<'PY'
import os, sys
from pathlib import Path

def on_stage(event, args):
    if event != "tempfile.mkdtemp":
        return
    path = Path(sys.argv[1])
    lock = path.with_name("settings.json.lock")
    assert path.name == "settings.json" and lock.is_dir()
    writer = os.environ["INSTALL_TEST_WRITER"]
    if writer != "changed":
        lock.rename(path.with_name("previous.lock"))
        lock.mkdir()
    if writer != "lock-only":
        path.write_text('{"theme":"new","packages":["npm:pi-subagents"]}', encoding="utf-8")

sys.addaudithook(on_stage)
PY
for writer in lock-only takeover changed; do
	echo '{"packages":["npm:pi-subagents"]}' > "$settings"
	PYTHONPATH="$scratch/injection" INSTALL_TEST_WRITER=$writer expect_failure recommended
	if [[ $writer == lock-only ]]; then
		[[ $output == *'lock changed'* && $(cat "$settings") == '{"packages":["npm:pi-subagents"]}' ]]
	else
		[[ $output == *'settings changed'* && $(cat "$settings") == '{"theme":"new","packages":["npm:pi-subagents"]}' ]]
	fi
	if [[ $writer != changed ]]; then
		[[ -d $settings.lock ]]
		rmdir "$settings.lock" "$PI_CODING_AGENT_DIR/previous.lock"
	else
		[[ ! -e $settings.lock ]]
	fi
done

# A crashed writer can leave an empty directory past Pi's stale timeout.
mkdir "$settings.lock"
run_installer_python - "$settings.lock" <<'PY'
import os, sys, time
old = time.time() - 60
os.utime(sys.argv[1], (old, old))
PY
run recommended
grep -Fq '"theme": "new"' "$settings"
grep -Fq '!skills/council-mode/**' "$settings"
[[ ! -e $settings.lock ]]

# A parse error must release our lock and leave the original bytes alone.
echo '{invalid' > "$settings"
if bash "$checkout/install-recommended-pkgs.sh" > "$scratch/invalid.log" 2>&1; then
	echo "installer accepted invalid settings" >&2
	exit 1
fi
[[ ! -e $settings.lock && $(cat "$settings") == '{invalid' ]]
echo "Installer tests passed"
