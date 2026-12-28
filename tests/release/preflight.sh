#!/usr/bin/env bash
# Public CLI refusal cases; no daemon or running installation is needed.
set -euo pipefail
unset SCOPESIGMA_RELEASE_SIGNING_KEY
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
fixture=$(mktemp -d) bundle_out=$(mktemp -d)
trap 'rm -rf -- "$fixture" "$bundle_out"' EXIT
mkdir -p "$fixture/scripts/release"
cp "$root/scripts/build-release-bundle.sh" "$fixture/scripts/"
git -C "$fixture" init -q
git -C "$fixture" -c user.name=Test -c user.email=test@example.invalid add .
git -C "$fixture" -c user.name=Test -c user.email=test@example.invalid commit -qm initial
git -C "$fixture" tag v0.3.0
refuses() {
  local expected=$1; shift
  if "$@" > "$fixture/output" 2>&1; then echo "FAIL: unexpectedly accepted: $*"; exit 1; fi
  if ! grep -Fq -- "$expected" "$fixture/output"; then cat "$fixture/output"; echo "FAIL: missing diagnostic: $expected"; exit 1; fi
  printf 'PASS: %s\n' "$expected"
}
# Output remains outside the fixture so it cannot dirty the checkout under test.
# Git ignores only the test harness output, not arbitrary bundle files.
printf '/output\n' > "$fixture/.git/info/exclude"
refuses '--test-migration requires --allow-untagged' bash "$fixture/scripts/build-release-bundle.sh" v0.3.0 --test-migration fail
refuses 'Missing tag' bash "$fixture/scripts/build-release-bundle.sh" v9.9.9
printf 'dirty\n' > "$fixture/untracked"
refuses 'Dirty checkout' bash "$fixture/scripts/build-release-bundle.sh" v0.3.0
rm "$fixture/untracked"
git -C "$fixture" -c user.name=Test -c user.email=test@example.invalid commit --allow-empty -qm second
refuses 'HEAD is not at tag' bash "$fixture/scripts/build-release-bundle.sh" v0.3.0
refuses 'release label' bash "$fixture/scripts/build-release-bundle.sh" --allow-untagged ../bad
if [[ ${1:-} == --admission-only ]]; then exit 0; fi
# Image clean-up after `docker save`, with a logging Docker stub (no daemon, no real images):
# the builder removes exactly the references it tagged in that run unless --keep-images is given.
mkdir -p "$fixture/drizzle/meta" "$fixture/builder-bin" "$fixture/src/shared" "$fixture/scripts/ops"
cp "$root/scripts/ops/cutover-scopesigma.sh" "$fixture/scripts/ops/"
printf 'export const RELEASE_LABEL = "v0.3.0";\n' > "$fixture/src/shared/about-format.ts"
printf '{"entries":[{"idx":0,"when":1000,"tag":"0000_fixture"}]}\n' > "$fixture/drizzle/meta/_journal.json"
printf 'select 1;\n' > "$fixture/drizzle/0000_fixture.sql"
cp "$root/scripts/release/"{migration-hashes.py,update-sources.json,env-defaults.json,release-common.sh,update.sh,update-support.mjs} "$fixture/scripts/release/"
printf 'services: {}\n' > "$fixture/scripts/release/compose.yaml"
cp "$root/scripts/release/install.sh" "$fixture/scripts/release/"
printf 'export const SOURCE_REPOSITORY_URL = "https://github.com/example/public-project";\n' > "$fixture/src/shared/product-name.ts"
printf 'fixture\n' > "$fixture/scripts/release/INSTALL.md"
printf 'licence fixture\n' > "$fixture/LICENSE"
printf 'licensing fixture\n' > "$fixture/LICENSING.md"
printf 'notices fixture\n' > "$fixture/THIRD_PARTY_NOTICES.md"
git -C "$fixture" -c user.name=Test -c user.email=test@example.invalid add drizzle scripts src LICENSE LICENSING.md THIRD_PARTY_NOTICES.md
git -C "$fixture" -c user.name=Test -c user.email=test@example.invalid commit -qm 'builder inputs'
cat > "$fixture/builder-bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$DOCKER_STUB_LOG"
case "$1 ${2:-}" in
  'info '*|'build '*|'image rm') exit 0 ;;
  'image ls') [[ -z ${DOCKER_STUB_LS_FAILS:-} ]] || exit 42; [[ "$*" != *"${DOCKER_STUB_EXISTING:-none}"* ]] || echo sha256:existing ;;
  'image inspect') printf '[{"Id":"sha256:1"},{"Id":"sha256:2"},{"Id":"sha256:3"},{"Id":"sha256:4"}]\n' ;;
  'save --output') : > "$3" ;;
  *) echo "Unexpected Docker call in builder test: $*" >&2; exit 99 ;;
esac
DOCKER
chmod 755 "$fixture/builder-bin/docker"
builds() {
  local log=$1; shift
  : > "$log"
  if ! env PATH="$fixture/builder-bin:$PATH" DOCKER_STUB_LOG="$log" bash "$fixture/scripts/build-release-bundle.sh" --allow-untagged stub --out "$bundle_out" "$@" > "$fixture/output" 2>&1; then
    cat "$fixture/output"; echo "FAIL: stubbed bundle build failed"; exit 1
  fi
}
printf 'select 1;\n' > "$fixture/drizzle/9999_update_test_only.sql"
refuses 'Test-only migrations must not exist in the source checkout' env PATH="$fixture/builder-bin:$PATH" DOCKER_STUB_LOG="$fixture/test-migration.log" bash "$fixture/scripts/build-release-bundle.sh" --allow-untagged forbidden --out "$bundle_out"
rm "$fixture/drizzle/9999_update_test_only.sql"
# #166: context discovery works on a dirty tree with no tag, output or Docker.
mkdir -p "$fixture/src/domain/fixtures" "$fixture/src/application" "$fixture/src/verification"
printf 'export const sample = 1;\n' > "$fixture/src/domain/fixtures/sample.ts"
printf 'import "../domain/fixtures/sample";\n' > "$fixture/src/application/uses-fixture.ts"
printf 'fixture-only helper\n' > "$fixture/src/application/synthetic-project.ts"
printf 'fixture-only helper\n' > "$fixture/src/verification/m3-evidence.ts"
: > "$fixture/list-context-docker.log"
if ! env HOME="$fixture/list-context-home" PATH="$fixture/builder-bin:$PATH" DOCKER_STUB_LOG="$fixture/list-context-docker.log" \
  bash "$fixture/scripts/build-release-bundle.sh" --list-context > "$fixture/output" 2>&1; then
  cat "$fixture/output"; echo 'FAIL: --list-context failed on a dirty tree'; exit 1
fi
expected_context=$(cat <<'CONTEXT'
LICENSE
LICENSING.md
THIRD_PARTY_NOTICES.md
drizzle/0000_fixture.sql
drizzle/meta/_journal.json
scripts/build-release-bundle.sh
scripts/ops/cutover-scopesigma.sh
scripts/release/INSTALL.md
scripts/release/compose.yaml
scripts/release/env-defaults.json
scripts/release/install.sh
scripts/release/migration-hashes.py
scripts/release/release-common.sh
scripts/release/update-sources.json
scripts/release/update-support.mjs
scripts/release/update.sh
src/application/uses-fixture.ts
src/shared/about-format.ts
src/shared/product-name.ts
CONTEXT
)
[[ $(tr '\0' '\n' < "$fixture/output" | LC_ALL=C sort) == "$expected_context" ]] \
  || { cat "$fixture/output"; echo 'FAIL: --list-context did not return exactly the allowed fixture paths'; exit 1; }
[[ ! -s $fixture/list-context-docker.log && ! -e $fixture/list-context-home && -z $(ls -A "$bundle_out") ]] \
  || { echo 'FAIL: --list-context called Docker or created build output'; exit 1; }
printf 'PASS: --list-context lists only allowed paths on a dirty tree without Docker or staging\n'
rm -r "$fixture/src/domain/fixtures" "$fixture/src/application" "$fixture/src/verification"
builds "$fixture/docker-default.log"
grep -Fq -- '--target runtime --build-arg STANDALONE_BUILD_CONTEXT=bundle ' "$fixture/docker-default.log"
for variant in fail commit; do
  variant_log="$fixture/docker-$variant.log"
  bundle_out="$bundle_out/$variant" builds "$variant_log" --test-migration "$variant"
  grep -Fq -- '--target runtime --build-arg STANDALONE_BUILD_CONTEXT=test-migration-bundle ' "$variant_log"
done
printf 'PASS: plain, fail and commit use the expected standalone contexts\n'
archives=("$bundle_out"/scopesigma-NOT-A-RELEASE-*-linux-amd64.tar.gz)
[[ ${#archives[@]} == 1 && -f ${archives[0]} && -f ${archives[0]}.sha256 ]] \
  || { echo 'FAIL: ScopeSigma bundle and checksum names missing'; exit 1; }
[[ ! -e ${archives[0]}.sha256.sig ]] || { echo 'FAIL: test-only bundle unexpectedly signed'; exit 1; }
(cd "$bundle_out" && sha256sum --check --strict --quiet "${archives[0]##*/}.sha256") || { echo 'FAIL: bundle checksum file does not verify'; exit 1; }
listing=$(tar -tzf "${archives[0]}" | sort)
for file in LICENSE LICENSING.md THIRD_PARTY_NOTICES.md; do
  grep -qx "./$file" <<< "$listing" || { echo "FAIL: bundle lacks $file"; exit 1; }
  [[ $(tar -xzOf "${archives[0]}" "./$file") == $(cat "$fixture/$file") ]] || { echo "FAIL: bundle $file differs from the checkout"; exit 1; }
done
[[ $(tar -xzOf "${archives[0]}" ./SHA256SUMS | awk '{print $2}' | LC_ALL=C sort | tr '\n' ' ') == 'INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md compose.yaml cutover-scopesigma.sh images.tar install.sh manifest.json release-common.sh update-support.mjs update.sh ' ]] \
  || { tar -xzOf "${archives[0]}" ./SHA256SUMS; echo 'FAIL: SHA256SUMS does not list exactly the twelve bundle files'; exit 1; }
mkdir "$fixture/extracted"
tar -xzf "${archives[0]}" -C "$fixture/extracted"
python3 - "$fixture/extracted" "$root" <<'PYTHON'
import json, pathlib, runpy, sys
p=pathlib.Path(sys.argv[1]); root=pathlib.Path(sys.argv[2]); m=json.loads((p/'manifest.json').read_text())
assert m['formatVersion']==2 and m['version'] is None
assert m['migrationCount']==len(m['migrations'])==1
assert m['migrations'][0]['hash']==__import__('hashlib').sha256(b'select 1;\n').hexdigest()
assert m['knownSources']==json.loads((root/'scripts/release/update-sources.json').read_text())['knownSources']
assert m['files']==sorted(line.split('  ')[1] for line in (p/'SHA256SUMS').read_text().splitlines())
for script, anchor in [('cutover-scopesigma.sh', 'cutover-from-v030'),
                       ('update-support.mjs', 'cutover-from-v030'),
                       ('install.sh', 'network-and-resource-limits')]:
    url = f'https://github.com/example/public-project/blob/main/docs/operations/SELF_HOSTING_REFERENCE.md#{anchor}'
    assert url in (p/script).read_text(), script
PYTHON
printf 'PASS: bundle ships LICENSE and LICENSING.md, both checksummed\n'
tagged=$(sed -n 's/^build .*--tag \(scopesigma-release-[a-z]*:[^ ]*\).*/\1/p' "$fixture/docker-default.log" | sort)
removed=$(sed -n 's/^image rm \(scopesigma-release-[a-z]*:.*\)$/\1/p' "$fixture/docker-default.log" | { grep -v '^scopesigma-release-build-' || true; } | sort)
[[ $(wc -l <<< "$tagged") == 4 && $tagged == "$removed" ]] || { cat "$fixture/docker-default.log"; echo 'FAIL: removed images differ from the four this run tagged'; exit 1; }
grep -q '^save ' "$fixture/docker-default.log" && [[ $(grep -n '^save ' "$fixture/docker-default.log" | cut -d: -f1) -lt $(grep -n '^image rm scopesigma-release-runtime' "$fixture/docker-default.log" | cut -d: -f1) ]] \
  || { echo 'FAIL: images removed before docker save'; exit 1; }
printf 'PASS: builder removes only the four images it tagged, after docker save\n'
builds "$fixture/docker-keep.log" --keep-images --test-version 0.2.0-test.1
latest=$(sed -n "s/^Bundle: //p" "$fixture/output")
tar -xzOf "$latest" ./manifest.json | python3 -c 'import json,sys; assert json.load(sys.stdin)["version"]=="0.2.0-test.1"'
if grep -E '^image rm scopesigma-release-(runtime|migration|operations|postgres):' "$fixture/docker-keep.log"; then echo 'FAIL: --keep-images removed release images'; exit 1; fi
grep -q 'Kept images: scopesigma-release-runtime:' "$fixture/output" || { cat "$fixture/output"; echo 'FAIL: --keep-images not reported'; exit 1; }
printf 'PASS: --keep-images keeps the release images\n'
: > "$fixture/docker-existing.log"
if env PATH="$fixture/builder-bin:$PATH" DOCKER_STUB_LOG="$fixture/docker-existing.log" DOCKER_STUB_EXISTING='reference=scopesigma-release-operations:' \
  bash "$fixture/scripts/build-release-bundle.sh" --allow-untagged stub --out "$bundle_out" > "$fixture/output" 2>&1; then
  cat "$fixture/output"; echo 'FAIL: builder accepted a pre-existing image reference'; exit 1
fi
grep -q 'already exists' "$fixture/output" || { cat "$fixture/output"; echo 'FAIL: pre-existing image not reported'; exit 1; }
if grep -E '^(build|image rm|save) ' "$fixture/docker-existing.log"; then echo 'FAIL: builder built or removed images despite a pre-existing reference'; exit 1; fi
printf 'PASS: builder refuses a pre-existing image reference and removes nothing\n'
: > "$fixture/docker-lsfail.log"
if env PATH="$fixture/builder-bin:$PATH" DOCKER_STUB_LOG="$fixture/docker-lsfail.log" DOCKER_STUB_LS_FAILS=1 \
  bash "$fixture/scripts/build-release-bundle.sh" --allow-untagged stub --out "$bundle_out" > "$fixture/output" 2>&1; then
  cat "$fixture/output"; echo 'FAIL: builder continued after a failed image query'; exit 1
fi
grep -q 'Could not query Docker' "$fixture/output" || { cat "$fixture/output"; echo 'FAIL: failed image query not reported'; exit 1; }
if grep -E '^(build|image rm|save) ' "$fixture/docker-lsfail.log"; then echo 'FAIL: builder built or removed images after a failed image query'; exit 1; fi
printf 'PASS: builder stops when the image query fails and removes nothing\n'
refuses 'Unknown option' bash "$root/scripts/release/install.sh" --bogus
refuses 'Port 3000 is reserved' bash "$root/scripts/release/install.sh" --yes --hostname 127.0.0.1 --port 3000

refuses 'Non-interactive input requires --yes' bash "$root/scripts/release/install.sh" </dev/null
refuses 'Provide one exact DNS hostname' bash "$root/scripts/release/install.sh" --yes --hostname https://server.example:8080
refuses 'Invalid IPv4 address' bash "$root/scripts/release/install.sh" --yes --hostname 127.01.0.1
refuses 'Invalid hostname label' bash "$root/scripts/release/install.sh" --yes --hostname a..example
refuses 'Port must be an integer' bash "$root/scripts/release/install.sh" --yes --hostname localhost --port 65536
refuses 'Installation directory already exists' bash "$root/scripts/release/install.sh" --yes --hostname localhost --install-dir "$fixture"
# Docker is an external system boundary. This stub only tests the prerequisite
# failure; it cannot build images or create any containers/volumes.
mkdir "$fixture/bin"
cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
exit 1
DOCKER
chmod 755 "$fixture/bin/docker"
refuses 'Docker Engine daemon is not reachable' env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --install-dir "$fixture/new-install"

cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  '--context default info') exit 0 ;;
  '--context default info --format {{.DockerRootDir}}') cat "$(dirname "$0")/../docker-root" ;;
  '--context default version --format {{.Server.Version}}') printf '%s\n' "24.0.0" ;;
  '--context default compose version --short')
    printf '%s\n' "2.24.0" ;;
  '--context default ps '*|'--context default volume ls '*) exit 0 ;;
  '--context default volume inspect '*|'--context default network inspect '*) exit 1 ;;
  *) echo 'Unexpected Docker call in prerequisite test' >&2; exit 99 ;;
esac
DOCKER
printf '/\n' > "$fixture/docker-root"
# The installer deliberately clears inherited environment. Put each fixture
# response in the fake CLI itself rather than relying on exported overrides.
sed -i 's/24.0.0/23.0.0/' "$fixture/bin/docker"
refuses 'Docker Engine >=24.0 is required' env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --install-dir "$fixture/new-install"
sed -i 's/23.0.0/24.0.0/; s/2.24.0/2.23.0/' "$fixture/bin/docker"
refuses 'Docker Compose plugin >=2.24 is required' env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --install-dir "$fixture/new-install"
sed -i 's/2.23.0/2.24.0/' "$fixture/bin/docker"
cat > "$fixture/bin/df" <<'DF'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n'
printf '/fixture 10000 9999 1 99%% /fixture\n'
DF
chmod 755 "$fixture/bin/df"
refuses 'At least 12 GiB free disk space is required' env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --install-dir "$fixture/new-install"
mkdir "$fixture/docker-data"
printf '%s\n' "$fixture/docker-data" > "$fixture/docker-root"
cat > "$fixture/bin/df" <<'DF'
#!/usr/bin/env bash
set -euo pipefail
fixture=$(cd -- "$(dirname "$0")/.." && pwd -P)
case "${!#}" in
  "$fixture") available=$(cat "$fixture/install-available") ;;
  "$fixture/docker-data") available=$(cat "$fixture/docker-available") ;;
  *) echo "Unexpected df path: ${!#}" >&2; exit 99 ;;
esac
[[ $available != error ]] || exit 1
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n'
printf '/fixture 30000000 1000 %s 1%% /fixture\n' "$available"
DF
printf '12582912\n' > "$fixture/install-available"
printf '12582911\n' > "$fixture/docker-available"
refuses "At least 12 GiB free disk space is required on $fixture/docker-data." env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --port 65534 --install-dir "$fixture/new-install"
printf '12582912\n' > "$fixture/docker-available"
refuses 'Missing regular bundle file: SHA256SUMS' env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --port 65534 --install-dir "$fixture/new-install"
if grep -Fq 'Skipping Docker free disk space check' "$fixture/output"; then
  cat "$fixture/output"; echo 'FAIL: visible Docker directory was skipped'; exit 1
fi
printf 'error\n' > "$fixture/docker-available"
refuses "Cannot check free disk space on $fixture/docker-data." env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --port 65534 --install-dir "$fixture/new-install"
printf '%s\n' "$fixture/desktop-vm/docker" > "$fixture/docker-root"
refuses 'Missing regular bundle file: SHA256SUMS' env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --port 65534 --install-dir "$fixture/new-install"
grep -Fq "Warning: Skipping Docker free disk space check: $fixture/desktop-vm/docker is not a directory visible to this installer." "$fixture/output" \
  || { cat "$fixture/output"; echo 'FAIL: hidden Docker data directory was not explained'; exit 1; }
grep -Fq 'Ensure at least 12 GiB is free in the Docker daemon VM or data disk before continuing.' "$fixture/output" \
  || { cat "$fixture/output"; echo 'FAIL: Docker-side capacity requirement was not explained'; exit 1; }
printf 'PASS: hidden Docker directory warns and gets past both disk checks without calling df on it\n'
printf '12582911\n' > "$fixture/install-available"
refuses "At least 12 GiB free disk space is required on $fixture." env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --port 65534 --install-dir "$fixture/new-install"
: > "$fixture/docker-root"
printf '12582912\n' > "$fixture/install-available"
refuses 'Docker did not report a data directory.' env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --port 65534 --install-dir "$fixture/new-install"
rm "$fixture/docker-root"
refuses 'Cannot read the Docker data directory.' env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --port 65534 --install-dir "$fixture/new-install"
printf '/\n' > "$fixture/docker-root"
cat > "$fixture/bin/df" <<'DF'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/fixture 999999999 0 999999999 1%% /\n'
DF
chmod 755 "$fixture/bin/df"
# Generic protection replaces any list of reserved names: an existing Compose project (containers or
# volumes), installation volume or network is refused, whatever the project is called.
cp "$fixture/bin/docker" "$fixture/docker-clean"
for existing in containers volumes volume network; do
  cp "$fixture/docker-clean" "$fixture/bin/docker"
  case $existing in
    containers) sed -i "s/^  '--context default ps '\*|'--context default volume ls '\*) exit 0 ;;/  '--context default ps '*) printf 'abc123\\\\n' ;;\n  '--context default volume ls '*) exit 0 ;;/" "$fixture/bin/docker"; expected='already has containers' ;;
    volumes) sed -i "s/^  '--context default ps '\*|'--context default volume ls '\*) exit 0 ;;/  '--context default ps '*) exit 0 ;;\n  '--context default volume ls '*) printf 'existing_database\\\\n' ;;/" "$fixture/bin/docker"; expected='already has volumes' ;;
    volume) sed -i "s/^  '--context default volume inspect '\*|'--context default network inspect '\*) exit 1 ;;/  '--context default volume inspect '*) exit 0 ;;\n  '--context default network inspect '*) exit 1 ;;/" "$fixture/bin/docker"; expected='Installation volume any-name_database already exists' ;;
    network) sed -i "s/^  '--context default volume inspect '\*|'--context default network inspect '\*) exit 1 ;;/  '--context default volume inspect '*) exit 1 ;;\n  '--context default network inspect '*) exit 0 ;;/" "$fixture/bin/docker"; expected='Installation network any-name_default already exists' ;;
  esac
  refuses "$expected" env PATH="$fixture/bin:$PATH" bash "$root/scripts/release/install.sh" --yes --hostname localhost --install-dir "$fixture/new-install" --project-name any-name
done
cp "$fixture/docker-clean" "$fixture/bin/docker"
# Docker 24's classic store uses a config digest for Id; newer containerd stores
# can use an index digest. A valid loaded linux/amd64 image must not be rejected
# merely because that store-specific identifier changed during archive import.
mkdir "$fixture/release"
cp "$root/scripts/release/"{install.sh,release-common.sh} "$fixture/release/"
printf 'fixture archive; never passed to a real Docker daemon\n' > "$fixture/release/images.tar"
printf 'fixture\n' > "$fixture/release/INSTALL.md"
printf 'licence fixture\n' > "$fixture/release/LICENSE"
printf 'licensing fixture\n' > "$fixture/release/LICENSING.md"
printf 'notices fixture\n' > "$fixture/release/THIRD_PARTY_NOTICES.md"
python3 - "$fixture/release/manifest.json" "$fixture/extracted/manifest.json" <<'PYTHON'
import json, sys
files=sorted(['images.tar','compose.yaml','install.sh','release-common.sh','manifest.json','INSTALL.md','LICENSE','LICENSING.md','THIRD_PARTY_NOTICES.md'])
m=json.load(open(sys.argv[2]))
m.update(formatVersion=2, version='0.2.0-test.1', label='fixture', tag=None,
         releaseStatus='NOT A RELEASE', files=files, migrationCount=19,
         migrations=[dict(tag='fixture_'+str(i),hash='0'*64) for i in range(19)])
for role in m['images']:
    m['images'][role].update(name='scopesigma-release-'+role+':fixture',id='sha256:'+'0'*64)
json.dump(m,open(sys.argv[1],'w'),indent=2)
PYTHON
cat > "$fixture/release/compose.yaml" <<'COMPOSE'
services:
  app:
    image: 'scopesigma-release-runtime:fixture'
COMPOSE
(cd "$fixture/release" && sha256sum images.tar compose.yaml install.sh release-common.sh INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md manifest.json > SHA256SUMS)
{
  printf 'c1abdf019fb2e29ecdadcc9314708f5ecbc3e572\n19\nNOT A RELEASE\n0.2.0-test.1\nfixture\n'
  for role in runtime migration operations postgres; do
    printf 'scopesigma-release-%s:fixture sha256:%064d\n' "$role" 0
  done
} > "$fixture/manifest-fields"
cat > "$fixture/bin/df" <<'DF'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n'
printf '/fixture 30000000 1000 24000000 1%% /fixture\n'
DF
cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  '--context default info') exit 0 ;;
  '--context default info --format {{.DockerRootDir}}') printf '/\n' ;;
  '--context default version --format {{.Server.Version}}') printf '24.0.0\n' ;;
  '--context default compose version --short') printf '2.24.0\n' ;;
  '--context default ps '*|'--context default volume ls '*) exit 0 ;;
  '--context default volume inspect '*|'--context default network inspect '*) exit 1 ;;
  '--context default load '*) exit 0 ;;
  '--context default run '*) cat "$(dirname "$0")/../manifest-fields" ;;
  '--context default image inspect --format {{.Id}} '*) printf 'sha256:%064d\n' 1 ;;
  '--context default image inspect --format {{.Os}}/{{.Architecture}} '*) cat "$(dirname "$0")/../platform" ;;
  '--context default compose --project-directory '*) [[ -e "$(dirname "$0")/../compose-ok" ]] && exit 0; exit 17 ;;
  *) echo 'Unexpected Docker call in loaded-image portability test' >&2; exit 99 ;;
esac
DOCKER
printf 'linux/amd64\n' > "$fixture/platform"
refuses 'INSTALL FAILED: initialising PostgreSQL' env PATH="$fixture/bin:$PATH" bash "$fixture/release/install.sh" --yes --hostname 127.0.0.1 --port 65534 --install-dir "$fixture/classic-install" --project-name scopesigma-installer-fixture
for file in LICENSE LICENSING.md THIRD_PARTY_NOTICES.md; do
  cmp -s "$fixture/release/$file" "$fixture/classic-install/$file" || { echo "FAIL: installer did not copy $file into the installation directory"; exit 1; }
done
printf 'PASS: installer copies LICENSE and LICENSING.md next to INSTALL.md\n'
# With every Compose step and probe succeeding (stub), the installer publishes installation.json:
# mode 600, exact fields from the validated manifest, no secrets and no hostname.
: > "$fixture/compose-ok"
if ! env PATH="$fixture/bin:$PATH" bash "$fixture/release/install.sh" --yes --hostname record-host.example --port 65534 --install-dir "$fixture/record-install" --project-name scopesigma-record-fixture > "$fixture/output" 2>&1; then
  cat "$fixture/output"; echo 'FAIL: stubbed successful install failed'; exit 1
fi
rm "$fixture/compose-ok"
[[ $(stat -c %a "$fixture/record-install/installation.json") == 600 ]] || { echo 'FAIL: installation.json is not mode 600'; exit 1; }
[[ -z $(find "$fixture/record-install" -maxdepth 1 -name '.installation.json.*') ]] || { echo 'FAIL: temporary installation record left behind'; exit 1; }
python3 - "$fixture/record-install" <<'PYTHON'
import hashlib, json, pathlib, re, sys
d = pathlib.Path(sys.argv[1]); text = (d/'installation.json').read_text(); r = json.loads(text)
sha = lambda name: hashlib.sha256((d/name).read_bytes()).hexdigest()
assert list(r) == ['formatVersion', 'version', 'label', 'releaseStatus', 'revision', 'projectName', 'composeSha256',
                   'manifestSha256', 'installedAt', 'updatedAt', 'writtenBy'], list(r)
assert r['formatVersion'] == 1 and r['version'] == '0.2.0-test.1' and r['label'] == 'fixture' and r['releaseStatus'] == 'NOT A RELEASE'
assert r['revision'] == 'c1abdf019fb2e29ecdadcc9314708f5ecbc3e572' and r['projectName'] == 'scopesigma-record-fixture'
assert r['composeSha256'] == sha('compose.yaml') and r['manifestSha256'] == sha('manifest.json')
assert re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ', r['installedAt']) and r['updatedAt'] is None and r['writtenBy'] == 'install.sh'
env = dict(l.split('=', 1) for l in (d/'.env').read_text().splitlines() if l and not l.startswith('#'))
for key in ('POSTGRES_PASSWORD', 'APP_DB_PASSWORD', 'PURGE_DB_PASSWORD'):
    assert env[key] not in text
assert 'record-host.example' not in text
PYTHON
printf 'PASS: successful install writes installation.json (mode 600, exact fields, no secrets or hostname)\n'
# Each licence file is a required, checksummed bundle file.
for file in LICENSE LICENSING.md THIRD_PARTY_NOTICES.md; do
  rm -rf "$fixture/missing-release" && cp -a "$fixture/release" "$fixture/missing-release" && rm "$fixture/missing-release/$file"
  refuses "Missing regular bundle file: $file" env PATH="$fixture/bin:$PATH" bash "$fixture/missing-release/install.sh" --yes --hostname 127.0.0.1 --port 65534 --install-dir "$fixture/missing-$file" --project-name scopesigma-installer-fixture
  [[ ! -e $fixture/missing-$file ]] || { echo "FAIL: installation directory created without $file"; exit 1; }
  rm -rf "$fixture/missing-release" && cp -a "$fixture/release" "$fixture/missing-release" && sed -i "/ $file\$/d" "$fixture/missing-release/SHA256SUMS"
  refuses 'Invalid SHA256SUMS entries' env PATH="$fixture/bin:$PATH" bash "$fixture/missing-release/install.sh" --yes --hostname 127.0.0.1 --port 65534 --install-dir "$fixture/unlisted-$file" --project-name scopesigma-installer-fixture
done
# Records, not newlines, are counted: an unterminated eighth line, a duplicate or a path outside
# the allowlist is refused before sha256sum reads anything or a directory is created.
printf 'outside\n' > "$fixture/outside-file"
outside_sum=$(sha256sum "$fixture/outside-file" | awk '{print $1}')
for kind in unterminated duplicate traversal binary escaped crlf empty blank extra-field; do
  rm -rf "$fixture/missing-release" && cp -a "$fixture/release" "$fixture/missing-release"
  case "$kind" in
    unterminated) printf '%s  ../outside-file' "$outside_sum" >> "$fixture/missing-release/SHA256SUMS" ;;
    duplicate) sed -i '$d' "$fixture/missing-release/SHA256SUMS"; grep ' LICENSE$' "$fixture/release/SHA256SUMS" >> "$fixture/missing-release/SHA256SUMS" ;;
    traversal) sed -i '$d' "$fixture/missing-release/SHA256SUMS"; printf '%s  ../outside-file\n' "$outside_sum" >> "$fixture/missing-release/SHA256SUMS" ;;
    binary) sed -i 's/  LICENSE$/ *LICENSE/' "$fixture/missing-release/SHA256SUMS" ;;
    escaped) sed -i 's/^\(.*  LICENSE\)$/\\\1/' "$fixture/missing-release/SHA256SUMS" ;;
    crlf) sed -i 's/$/\r/' "$fixture/missing-release/SHA256SUMS" ;;
    empty) : > "$fixture/missing-release/SHA256SUMS" ;;
    blank) printf '\n' >> "$fixture/missing-release/SHA256SUMS" ;;
    extra-field) sed -i 's/  LICENSE$/  LICENSE extra/' "$fixture/missing-release/SHA256SUMS" ;;
  esac
  expected='Invalid SHA256SUMS entries'
  # CRLF and an empty file also break the helper's own record, which is checked first, before sourcing.
  [[ $kind != crlf && $kind != empty ]] || expected='release-common.sh does not match SHA256SUMS'
  refuses "$expected" env PATH="$fixture/bin:$PATH" bash "$fixture/missing-release/install.sh" --yes --hostname 127.0.0.1 --port 65534 --install-dir "$fixture/sums-$kind" --project-name scopesigma-installer-fixture
  [[ ! -e $fixture/sums-$kind ]] || { echo "FAIL: installation directory created for $kind SHA256SUMS"; exit 1; }
done
rm -rf "$fixture/missing-release" && cp -a "$fixture/release" "$fixture/missing-release" && printf 'tampered\n' >> "$fixture/missing-release/LICENSING.md"
refuses 'Bundle checksum verification failed' env PATH="$fixture/bin:$PATH" bash "$fixture/missing-release/install.sh" --yes --hostname 127.0.0.1 --port 65534 --install-dir "$fixture/tampered-licensing" --project-name scopesigma-installer-fixture
rm -rf "$fixture/missing-release"
printf 'PASS: installer refuses a missing, unlisted or altered licence file before installing\n'

printf 'linux/arm64\n' > "$fixture/platform"
refuses 'Loaded image must be linux/amd64' env PATH="$fixture/bin:$PATH" bash "$fixture/release/install.sh" --yes --hostname 127.0.0.1 --port 65534 --install-dir "$fixture/wrong-platform" --project-name scopesigma-installer-fixture

# The fixture install passes --port 65534 (8080 may be in use on the test host); the default
# itself is checked against install.sh's own fallback.
grep -Fqx "port=\${SCOPESIGMA_INSTALL_PORT:-$(python3 -c 'import json,sys; print(next(e["value"] for e in json.load(open(sys.argv[1])) if e["key"]=="SCOPESIGMA_PORT"))' "$root/scripts/release/env-defaults.json")}" "$root/scripts/release/install.sh" \
  || { echo 'FAIL: env-defaults SCOPESIGMA_PORT differs from the installer default'; exit 1; }
python3 - "$root/scripts/release/env-defaults.json" "$fixture/classic-install/.env" <<'PYTHON'
import json, re, sys
entries=json.load(open(sys.argv[1])); lines=open(sys.argv[2]).read().splitlines()
for e in entries:
    if e['key']=='SCOPESIGMA_PORT': e['value']='65534'
actual={}
for line in lines:
    match=re.fullmatch(r'(# )?([A-Z][A-Z0-9_]*)=(.*)',line)
    if match: actual[match[2]]=(bool(match[1]),match[3])
assert set(actual)=={e['key'] for e in entries}
for e in entries:
    comment,value=actual[e['key']]
    assert comment==(e['kind']=='commented-placeholder')
    if 'value' in e: assert value==e['value']
    if e['kind']=='generated-secret': assert re.fullmatch('[a-f0-9]{64}',value)
PYTHON
printf 'PASS: env-defaults matches the installer keys, defaults, placeholders and secret generation\n'
# Dynamic file-list admission: no hard-coded ceiling; required floor remains mandatory.
printf 'linux/amd64\n' > "$fixture/platform"
for kind in extra missing malformed unsafe duplicate; do
  rm -rf "$fixture/list-release"; cp -a "$fixture/release" "$fixture/list-release"
  python3 - "$fixture/list-release" "$kind" <<'PYTHON'
import json, pathlib, sys
p=pathlib.Path(sys.argv[1]); kind=sys.argv[2]; m=json.loads((p/'manifest.json').read_text())
if kind=='extra': m['files'].append('extra.txt'); m['files'].sort(); (p/'extra.txt').write_text('extra')
if kind=='missing': m['files'].remove('LICENSE')
if kind=='unsafe': m['files'].append('../outside-file')
if kind=='duplicate': m['files'].append('LICENSE')
(p/'manifest.json').write_text(json.dumps(m,indent=None if kind=='malformed' else 2)+'\n')
PYTHON
  (cd "$fixture/list-release"; sha256sum images.tar compose.yaml install.sh release-common.sh INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md manifest.json > SHA256SUMS; if [[ $kind == extra ]]; then sha256sum extra.txt >> SHA256SUMS; fi)
  expected='Invalid manifest files list'
  [[ $kind != extra ]] || expected='INSTALL FAILED: initialising PostgreSQL'
  refuses "$expected" env PATH="$fixture/bin:$PATH" bash "$fixture/list-release/install.sh" --yes --hostname localhost --port 65534 --install-dir "$fixture/list-$kind"
done
# The helper is checked against its SHA256SUMS record before it is sourced: altered code never runs.
rm -rf "$fixture/list-release"; cp -a "$fixture/release" "$fixture/list-release"
printf 'echo HELPER-RAN\n' >> "$fixture/list-release/release-common.sh"
refuses 'release-common.sh does not match SHA256SUMS' bash "$fixture/list-release/install.sh" --yes --hostname localhost
if grep -q HELPER-RAN "$fixture/output"; then echo 'FAIL: altered helper ran before its checksum check'; exit 1; fi
cp "$fixture/release/release-common.sh" "$fixture/list-release/release-common.sh"
sed -i '/  release-common.sh$/d' "$fixture/list-release/SHA256SUMS"
refuses 'release-common.sh does not match SHA256SUMS' bash "$fixture/list-release/install.sh" --yes --hostname localhost
grep ' release-common.sh$' "$fixture/release/SHA256SUMS" >> "$fixture/list-release/SHA256SUMS"
grep ' release-common.sh$' "$fixture/release/SHA256SUMS" >> "$fixture/list-release/SHA256SUMS"
refuses 'release-common.sh does not match SHA256SUMS' bash "$fixture/list-release/install.sh" --yes --hostname localhost
cp "$fixture/release/SHA256SUMS" "$fixture/list-release/SHA256SUMS"
printf 'PASS: installer verifies release-common.sh against SHA256SUMS before sourcing it\n'
rm "$fixture/list-release/release-common.sh"
refuses 'Missing regular bundle file: release-common.sh' bash "$fixture/list-release/install.sh" --yes --hostname localhost

# A clean tag-based build derives its version from the tag and requires a key.
printf '*\n' >> "$fixture/.git/info/exclude"
git -C "$fixture" tag v0.3.0-rc.2
: > "$fixture/docker-release.log"
release_builder=(env PATH="$fixture/builder-bin:$PATH" DOCKER_STUB_LOG="$fixture/docker-release.log"
                 bash "$fixture/scripts/build-release-bundle.sh" v0.3.0-rc.2 --out "$bundle_out")
name=scopesigma-v0.3.0-rc.2-linux-amd64.tar.gz
signed="$bundle_out/$name"
refuses 'Set SCOPESIGMA_RELEASE_SIGNING_KEY' "${release_builder[@]}"
[[ ! -s $fixture/docker-release.log && ! -e $signed ]]
printf 'not a private key\n' > "$bundle_out/invalid-key.pem"
SCOPESIGMA_RELEASE_SIGNING_KEY="$bundle_out/invalid-key.pem" refuses 'Release checksum signing failed' "${release_builder[@]}"
[[ ! -e $signed && ! -e $signed.sha256 && ! -e $signed.sha256.sig ]]
rm -- "$bundle_out/invalid-key.pem"
mkdir "$fixture/trusted" "$bundle_out/keys"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$bundle_out/keys/publisher-key.pem" 2> "$fixture/keygen.log"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$bundle_out/keys/other-key.pem" 2> "$fixture/keygen.log"
openssl pkey -in "$bundle_out/keys/publisher-key.pem" -pubout -out "$fixture/trusted/publisher.pem"
openssl pkey -in "$bundle_out/keys/other-key.pem" -pubout -out "$fixture/trusted/other.pem"
cp "$root/scripts/release/verify-release-bundle.sh" "$fixture/trusted/"
SCOPESIGMA_RELEASE_SIGNING_KEY="$bundle_out/keys/publisher-key.pem" "${release_builder[@]}" > "$fixture/output" 2>&1 \
  || { cat "$fixture/output"; exit 1; }
grep -Fq -- '--target runtime --build-arg STANDALONE_BUILD_CONTEXT=bundle ' "$fixture/docker-release.log"
verifier="$fixture/trusted/verify-release-bundle.sh"
publisher="$fixture/trusted/publisher.pem"
fingerprint=$(openssl pkey -pubin -in "$publisher" -outform DER | sha256sum)
fingerprint=${fingerprint%% *}
verified=$(bash "$verifier" "$signed" "$publisher" "$fingerprint")
(cd -- "$verified" && sha256sum --check --strict --quiet SHA256SUMS)
python3 -c 'import json,sys; m=json.load(open(sys.argv[1])); assert m["version"]=="0.3.0-rc.2" and m["releaseStatus"]=="RELEASE"' "$verified/manifest.json"
printf 'PASS: tagged bundle requires signing and verifies with the pinned disposable publisher key\n'

# Exercise both signed-record markers and both local sha256sum output modes.
# A wrapper forces the mode on Linux so we can reproduce Git for Windows output.
mkdir -p "$fixture/checksum-bin"
cat > "$fixture/checksum-bin/sha256sum" <<'SUM'
#!/usr/bin/env bash
exec "$REAL_SHA256SUM" "$@" "$CHECKSUM_MODE"
SUM
chmod 755 "$fixture/checksum-bin/sha256sum"
real_sha256sum=$(command -v sha256sum)
checksum_archive="$fixture/$name"
cp -- "$signed" "$checksum_archive"
for signed_mode in --text --binary; do
  (cd -- "$fixture" && sha256sum "$signed_mode" -- "$name" > "$name.sha256")
  openssl dgst -sha256 -sign "$bundle_out/keys/publisher-key.pem" \
    -out "$checksum_archive.sha256.sig" "$checksum_archive.sha256"
  for local_mode in --text --binary; do
    verified=$(PATH="$fixture/checksum-bin:$PATH" REAL_SHA256SUM="$real_sha256sum" \
      CHECKSUM_MODE="$local_mode" bash "$verifier" "$checksum_archive" "$publisher" "$fingerprint")
    (cd -- "$verified" && sha256sum --check --strict --quiet SHA256SUMS)
    printf 'PASS: %s signed checksum with %s sha256sum output\n' "$signed_mode" "$local_mode"
  done
done

# Exercise the guide's actual update commands, including its initial backup.
# Any extraction or Docker use records an event.
update_steps="$fixture/documented-update.sh"
awk '
  /^## Update an existing release installation$/ { update = 1; next }
  update && /^## / { exit }
  update && /^   ```bash$/ { code = 1; next }
  code && /^   ```$/ { code = 0; next }
  code { sub(/^   /, ""); print }
' "$root/scripts/release/INSTALL.md" > "$update_steps"
[[ -s $update_steps ]]
mkdir "$fixture/verification-bin"
for tool in tar docker; do
  cat > "$fixture/verification-bin/$tool" <<'PROBE'
#!/usr/bin/env bash
printf '%s\n' "${0##*/}" >> "$VERIFICATION_EVENTS"
exit 99
PROBE
done
chmod 755 "$fixture/verification-bin/"*
for scenario in missing-signature wrong-signer modified-archive substituted-archive wrong-archive-name wrong-publisher-key; do
  downloads="$fixture/$scenario"
  mkdir "$downloads"
  archive="$downloads/$name"
  cp -- "$signed" "$archive"
  cp -- "$signed.sha256" "$archive.sha256"
  cp -- "$signed.sha256.sig" "$archive.sha256.sig"
  key=$publisher
  case "$scenario" in
    missing-signature)
      rm -- "$archive.sha256.sig"
      expected='Missing regular release asset'
      ;;
    wrong-signer)
      openssl dgst -sha256 -sign "$bundle_out/keys/other-key.pem" -out "$archive.sha256.sig" "$archive.sha256"
      expected='signature is invalid'
      ;;
    modified-archive)
      printf 'tampered\n' >> "$archive"
      expected='does not match the selected archive name and contents'
      ;;
    substituted-archive)
      printf 'replacement archive\n' > "$archive"
      (cd -- "$downloads" && sha256sum -- "$name" > "$name.sha256")
      openssl dgst -sha256 -sign "$bundle_out/keys/other-key.pem" -out "$archive.sha256.sig" "$archive.sha256"
      expected='signature is invalid'
      ;;
    wrong-archive-name)
      other_name=scopesigma-v0.3.0-rc.1-linux-amd64.tar.gz
      cp -- "$signed" "$downloads/$other_name"
      (cd -- "$downloads" && sha256sum -- "$other_name" > "$name.sha256")
      openssl dgst -sha256 -sign "$bundle_out/keys/publisher-key.pem" -out "$archive.sha256.sig" "$archive.sha256"
      expected='does not match the selected archive name and contents'
      ;;
    wrong-publisher-key)
      key="$fixture/trusted/other.pem"
      expected='fingerprint does not match'
      ;;
  esac
  for action in install update; do
    installation="$fixture/signing-$action"
    if [[ $action == update ]]; then
      installation="$fixture/signing-home/scopesigma"
      mkdir -p "$installation"
      printf 'existing installation\n' > "$installation/installation.json"
    fi
    events="$fixture/verification-events"
    : > "$events"
    refuses "$expected" env HOME="$fixture/signing-home" PATH="$fixture/verification-bin:$PATH" VERIFICATION_EVENTS="$events" bash -c '
      VERIFIED_BUNDLE_DIR=$(bash "$1" "$2" "$3" "$4")
      if [[ $5 == update ]]; then
        source "$7"
      else
        cd -- "${VERIFIED_BUNDLE_DIR:?Verify and unpack the release first}" &&
          ./install.sh --install-dir "$6"
      fi
    ' bash "$verifier" "$archive" "$key" "$fingerprint" "$action" "$installation" "$update_steps"
    grep -Fq 'Verify and unpack the release first' "$fixture/output"
    [[ ! -s $events && -z $(find "$downloads" -mindepth 1 -maxdepth 1 -type d -print) ]]
    if [[ $action == install ]]; then
      [[ ! -e $installation ]]
    else
      [[ $(ls -A -- "$installation") == installation.json && $(cat "$installation/installation.json") == 'existing installation' ]]
    fi
    printf 'PASS: %s rejects %s before extraction, Docker or installation changes\n' "$action" "$scenario"
  done
done
refuses 'Release tag must be' bash "$fixture/scripts/build-release-bundle.sh" arbitrary
refuses 'requires --allow-untagged' bash "$fixture/scripts/build-release-bundle.sh" v0.3.0 --test-version 0.4.0
refuses 'Invalid --test-version' bash "$fixture/scripts/build-release-bundle.sh" --allow-untagged bad --test-version nope
printf 'PASS: release version derivation and test-version validation\n'
# SemVer 2.0 (no build metadata): leading zeros, empty identifiers and other junk are refused,
# hyphens inside pre-release identifiers are accepted.
for bad in 01.2.3 1.02.3 1.2.3-.. 1.2.3- 1.2.3-01 1.2.3+build 1.2; do
  refuses 'Invalid --test-version' bash "$fixture/scripts/build-release-bundle.sh" --allow-untagged bad --test-version "$bad"
done
rm -f "$bundle_out"/scopesigma-NOT-A-RELEASE-*
builds "$fixture/docker-semver.log" --test-version 1.2.3-rc-1.0
semver_archive=("$bundle_out"/scopesigma-NOT-A-RELEASE-*-linux-amd64.tar.gz)
tar -xzOf "${semver_archive[0]}" ./manifest.json | python3 -c 'import json,sys; assert json.load(sys.stdin)["version"]=="1.2.3-rc-1.0"' \
  || { echo 'FAIL: valid hyphenated pre-release refused or altered'; exit 1; }
# Builder and installer must apply the identical pattern.
builder_semver=$(sed -n "s/^semver='\^\(.*\)\$'$/\1/p" "$root/scripts/build-release-bundle.sh")
node_semver=$(sed -n 's|^const semver=v=>typeof v==="string"&&/\^\(.*\)\$/\.test(v);$|\1|p' "$root/scripts/release/release-common.sh")
[[ -n $builder_semver && $builder_semver == "$node_semver" ]] || { echo "FAIL: builder and installer SemVer patterns differ"; exit 1; }
grep -Fq "semver = r'$builder_semver'" "$root/scripts/build-release-bundle.sh" || { echo 'FAIL: builder metadata SemVer pattern differs'; exit 1; }
printf 'PASS: strict SemVer validation, identical in builder and installer\n'
