#!/usr/bin/env bash
# Run alone for the stubbed test, or pass a cut-over installation directory.
# The installation check uses the pinned Docker Node image if host Node is absent.
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
if (( $# == 0 )); then
  CUTOVER_UPDATE_PREFLIGHT_ONLY=1 bash "$root/tests/release/cutover-stub.sh"
  exit 0
fi
install=$1
[[ $install == /* ]] || install=$PWD/$install
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir "$fixture/bundle" "$fixture/bin"
cp "$root/scripts/release/"{update.sh,release-common.sh,update-support.mjs} "$fixture/bundle/"
for file in INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md compose.yaml cutover-scopesigma.sh images.tar install.sh; do
  printf 'synthetic\n' > "$fixture/bundle/$file"
done
python3 - "$install" "$fixture/bundle" <<'PY'
import json,pathlib,sys,hashlib
install,bundle=map(pathlib.Path,sys.argv[1:])
s=json.loads((install/'manifest.json').read_text())
t=dict(s,version='0.4.1',label='v0.4.1',minimumUpdateFrom='0.4.0',envDefaults=[])
t['files']=sorted(p.name for p in bundle.iterdir())+['manifest.json']
t['files']=sorted(t['files'])
(bundle/'manifest.json').write_text(json.dumps(dict(files=t.pop('files'),**t),indent=2)+'\n')
(bundle/'SHA256SUMS').write_text(''.join(hashlib.sha256((bundle/f).read_bytes()).hexdigest()+'  '+f+'\n' for f in json.loads((bundle/'manifest.json').read_text())['files']))
PY
# Stop at the Docker boundary after the actual update.sh checksums, file modes,
# unquoted project parser and installed compose identity checks have all passed.
cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
printf 'UPDATE_PREFLIGHT_DOCKER_BOUNDARY\n' >&2
exit 1
DOCKER
chmod +x "$fixture/bin/docker"
# docker info is deliberately redirected by update.sh; record its invocation externally.
sed -i "2a printf 'reached\\\\n' > '$fixture/docker-boundary'" "$fixture/bin/docker"
if (
  while IFS= read -r key; do
    case "$key" in COMPOSE_*|SCOPESIGMA_*|POSTGRES_*|APP_DB_*|PURGE_DB_*|DATABASE_URL|APPLICATION_DATABASE_URL|PURGE_DATABASE_URL|SOURCE_*|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_CONFIG) unset "$key" ;; esac
  done < <(compgen -e)
  PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$install"
) > "$fixture/output" 2>&1; then
  echo 'FAIL: updater should stop at offline Docker boundary'; exit 1
fi
[[ -s $fixture/docker-boundary ]] || { cat "$fixture/output"; exit 1; }
grep -Fq 'Docker Engine daemon is not reachable' "$fixture/output"
printf 'PASS: update.sh preflight accepts cut-over project, modes and compose identity\n'
env_value() {
  awk -F= -v key="$1" '$1 == key { print substr($0, length(key) + 2) }' "$install/.env"
}
project=$(env_value COMPOSE_PROJECT_NAME)
port=$(env_value SCOPESIGMA_PORT)
run_identity() {
  if command -v node >/dev/null; then
    node "$fixture/bundle/update-support.mjs" identity "$1" "$fixture/bundle" "$project"
  else
    local node_image
    node_image=$(awk '$1 == "FROM" && $3 == "AS" && $4 == "base" { print $2 }' "$root/Dockerfile")
    docker run --rm --network none --user "$(id -u):$(id -g)" \
      --volume "$1:/install:ro" --volume "$fixture/bundle:/bundle:ro" \
      "$node_image" node /bundle/update-support.mjs identity /install /bundle "$project"
  fi
}
run_identity "$install" > "$fixture/identity.json"
python3 - "$fixture/identity.json" "$project" "$port" <<'PY'
import json,sys
p=json.load(open(sys.argv[1]));assert p['source']['version']=='0.4.0' and p['target']['version']=='0.4.1'
assert p['projectName']==sys.argv[2] and p['port']==sys.argv[3]
PY
printf 'PASS: update identity accepts cut-over installation for the next release\n'
# A v0.3.0 installation (old SCOPEDELTA_* keys) is pointed to the one-time cutover.
cp -a "$install" "$fixture/v030"
sed -i 's/^SCOPESIGMA_/SCOPEDELTA_/' "$fixture/v030/.env"
if run_identity "$fixture/v030" > "$fixture/old-identity.out" 2>&1; then
  echo 'FAIL: identity accepted old SCOPEDELTA_ keys'; exit 1
fi
grep -Fq 'run the one-time v0.4.0 cutover (cutover-scopesigma.sh' "$fixture/old-identity.out" || { cat "$fixture/old-identity.out"; exit 1; }
if grep -Fq 'Missing required .env key' "$fixture/old-identity.out"; then exit 1; fi
printf 'PASS: update identity points old ScopeDelta .env keys to the v0.4.0 cutover\n'
