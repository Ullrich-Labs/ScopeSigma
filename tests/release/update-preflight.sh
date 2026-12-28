#!/usr/bin/env bash
set -euo pipefail
# update.sh refuses exported Compose/database overrides. The gate's quality
# container exports such variables, so start every case from a clean set; cases
# that test the refusal set their variable explicitly.
while IFS= read -r key; do
  case "$key" in
    COMPOSE_*|SCOPESIGMA_*|POSTGRES_*|APP_DB_*|PURGE_DB_*|DATABASE_URL|APPLICATION_DATABASE_URL|PURGE_DATABASE_URL|SOURCE_*|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_CONFIG) unset "$key" ;;
  esac
done < <(compgen -e)
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
refuses() {
  local expected=$1; shift
  if "$@" > "$fixture/output" 2>&1; then cat "$fixture/output"; echo "FAIL: accepted $expected"; exit 1; fi
  grep -Fq -- "$expected" "$fixture/output" || { cat "$fixture/output"; echo "FAIL: missing $expected"; exit 1; }
  printf 'PASS: %s\n' "$expected"
}
for command in --rollback --bogus; do
  refuses 'not available in this release' bash "$root/scripts/release/update.sh" "$command"
done
# The fixed allowlist is checked before any image or shared helper can execute.
mkdir "$fixture/bundle"
cp "$root/scripts/release/"{update.sh,release-common.sh,update-support.mjs,install.sh} "$fixture/bundle/"
for file in INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md compose.yaml cutover-scopesigma.sh images.tar; do printf 'fixture\n' > "$fixture/bundle/$file"; done
printf '{\n  "files": [\n    "INSTALL.md",\n    "LICENSE",\n    "LICENSING.md",\n    "THIRD_PARTY_NOTICES.md",\n    "compose.yaml",\n    "images.tar",\n    "install.sh",\n    "manifest.json",\n    "release-common.sh",\n    "update-support.mjs",\n    "update.sh",\n    "unapproved.sh"\n  ],\n  "formatVersion": 2\n}\n' > "$fixture/bundle/manifest.json"
: > "$fixture/bundle/SHA256SUMS"
refuses 'fixed bundle allowlist' bash "$fixture/bundle/update.sh" --yes
mkdir "$fixture/install" "$fixture/bin"
chmod 700 "$fixture/install"
printf "fixture\n" > "$fixture/install/INSTALL.md"
cp "$root/scripts/release/compose.yaml" "$fixture/bundle/compose.yaml"
sed -i 's/@RUNTIME_IMAGE@/scopesigma-release-runtime:target/;s/@POSTGRES_IMAGE@/scopesigma-release-postgres:target/;s/@MIGRATION_IMAGE@/scopesigma-release-migration:target/;s/@OPERATIONS_IMAGE@/scopesigma-release-operations:target/' "$fixture/bundle/compose.yaml"
printf 'previous compose\n' > "$fixture/install/compose.yaml"
printf 'COMPOSE_PROJECT_NAME=sd98-fixture\nSCOPESIGMA_PORT=3409\nSCOPESIGMA_ALLOWED_HOSTS=localhost\nPOSTGRES_PASSWORD=secret\nAPP_DB_PASSWORD=secret\nPURGE_DB_PASSWORD=secret\n' > "$fixture/install/.env"
chmod 600 "$fixture/install/.env"
python3 - "$fixture" <<'PY'
import pathlib,json,hashlib,sys
p=pathlib.Path(sys.argv[1]);rev='a'*40
images=lambda suffix:{r:dict(name='scopesigma-release-'+r+':'+suffix,id='sha256:'+'c'*64) for r in ['runtime','migration','operations','postgres']}
s=dict(formatVersion=1,label='v0.1.0',releaseStatus='RELEASE',revision=rev,migrationCount=1,images=images('source'))
t=dict(formatVersion=2,version='0.2.0',label='v0.2.0',tag='v0.2.0',releaseStatus='RELEASE',revision='d'*40,migrationCount=1,images=images('target'),platform='linux/amd64',minimumUpdateFrom='0.1.0',knownSources=[dict(revision=rev,version='0.1.0',tag='v0.1.0',composeSha256=hashlib.sha256((p/'install/compose.yaml').read_bytes()).hexdigest())],migrations=[dict(tag='0000',hash='b'*64)],envDefaults=[dict(key='COMPOSE_PROJECT_NAME',kind='install-time')],files=sorted(f.name for f in (p/'bundle').iterdir() if f.name!='SHA256SUMS'))
t={'files':t.pop('files'),**t}
(p/'install/manifest.json').write_text(json.dumps(s,indent=2)+'\n');(p/'bundle/manifest.json').write_text(json.dumps(t,indent=2)+'\n');(p/'target-original.json').write_text(json.dumps(t,indent=2)+'\n');(p/'source-original.json').write_text(json.dumps(s,indent=2)+'\n')
PY
cat > "$fixture/bin/df" <<'DF'
#!/usr/bin/env bash
scenario=$(cat "$(dirname "$0")/../scenario")
available=999999999
[[ $scenario != low-disk ]] || available=1
printf '%s\n' "$*" >> "$(dirname "$0")/../df.log"
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/fixture 999999999 0 %s 1%% /\n' "$available"
DF
# The host kernel decides the WSL rules (D-220). Report a native Linux kernel unless a
# case sets one, so the suite gives the same result on a WSL 2 or native gate host.
cat > "$fixture/bin/uname" <<'UNAME'
#!/usr/bin/env bash
fixture=$(cd -- "$(dirname "$0")/.." && pwd -P)
if [[ $* == -r ]]; then cat "$fixture/host-kernel" 2>/dev/null || echo 6.8.0-90-generic; exit 0; fi
exec "$(type -P -a uname | grep -vxF "$fixture/bin/uname" | head -n 1)" "$@"
UNAME
cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
fixture=$(cd -- "$(dirname "$0")/.." && pwd -P)
scenario=$(cat "$fixture/scenario")
printf '%s\n' "$*" >> "$fixture/docker.log"
shift 2 # --context default
if [[ $scenario == status-safety || $scenario == status-offline ]];then
 case "$1" in
  load|create|start|stop|rm|cp) echo 'FAIL: status attempted Docker mutation' >&2;exit 95 ;;
  run)
   [[ " $* " != *' --name '* ]] || { echo 'FAIL: status used a fixed helper container name' >&2;exit 95; }
   if [[ $* == *'/bundle/update-support.mjs'* ]];then
    [[ $* == *'dst=/installation,readonly'* ]] || { echo 'FAIL: status helper can write installation' >&2;exit 95; }
   fi ;;
 esac
fi
case "$1" in
 info)
  case "$*" in
   *DockerRootDir*) cat "$fixture/docker-root-dir" 2>/dev/null || echo /not-visible ;;
   *OperatingSystem*) cat "$fixture/docker-os" 2>/dev/null || echo 'Ubuntu 24.04.3 LTS' ;;
   *KernelVersion*) cat "$fixture/docker-kernel" 2>/dev/null || echo 6.8.0-90-generic ;;
  esac; exit 0 ;;
 version) echo 24.0.0; exit 0 ;;
 load) exit 0 ;;
 image) if [[ $* == *Architecture* ]];then echo linux/amd64;elif [[ $* == *':source'* && $scenario == resume && -d $fixture/install/updates ]];then printf 'sha256:%064d\n' 0 | tr 0 c;else echo sha256:pg;fi; exit 0 ;;
 run)
  args=("$@");i=0
  for arg in "$@"; do
    if [[ $arg == -e ]]; then node "${args[@]:i}";exit;fi
    if [[ $arg == /bundle/update-support.mjs ]];then
      args=("${args[@]:i}")
      for j in "${!args[@]}";do args[$j]=${args[$j]//\/bundle/$fixture\/bundle};args[$j]=${args[$j]//\/installation/$fixture\/install};done
      if [[ $scenario == repair-busy && ${args[1]} == failure ]];then : > "$fixture/failure-observed";fi
      # Real docker -i forwards stdin even when Node never reads it. Model that
      # at the boundary so helper invocations cannot swallow typed confirmation.
      case "${args[1]}" in select|resume-admit|recovery-fields|previous-images|restore-pending|restore-cutover|backup-verify) cat >/dev/null ;; esac
      node "${args[@]}";exit
    fi
    ((i+=1))
  done
  [[ $* != *'--entrypoint postgres '*' --version'* ]] || { echo 'postgres (PostgreSQL) 18.6';exit; }
  echo 'Unexpected run' >&2;exit 99 ;;
 inspect)
  case "$*" in
   *config-hash*) echo cfg ;;
   *StartedAt*) echo '2026-11-13T00:00:00Z' ;;
   *Architecture*) echo linux/amd64 ;;
   *PortBindings*) echo '{}' ;;
   *Health*) [[ $scenario != unhealthy ]] && echo healthy || echo unhealthy ;;
   *Running*) [[ $scenario != status-offline ]] && echo true || echo false ;;
   *'.Image'*) echo sha256:pg ;;
   *) echo 'Unexpected inspect' >&2;exit 99 ;;
  esac;exit 0 ;;
 ps)
  if [[ $* == *'label=com.docker.compose.service=app'* ]];then [[ -f $fixture/app-removed ]] || echo app;exit 0;fi
  if [[ $* == *'label=com.docker.compose.oneoff='* ]];then
   if [[ ( $scenario == backup-busy && -f $fixture/app-stopped ) || ( $scenario == repair-busy && -f $fixture/repair-started ) ]];then echo busy-migration;fi;exit 0
  fi
  [[ $* == *--no-trunc* ]] || { printf 'short-pg\nshort-app\n';exit; };if [[ -f $fixture/app-stopped ]];then printf 'pg\n';if [[ $scenario == backup-busy || ( $scenario == repair-busy && -f $fixture/repair-started ) ]];then printf 'busy-migration\n';fi;else printf 'pg\napp\n';fi;exit 0 ;;
 rm) [[ $scenario != app-remove-fails ]] || exit 42; [[ $* != *app* ]] || { : > "$fixture/app-removed";: > "$fixture/app-stopped"; };exit 0 ;;
 create) echo synthetic-copy;exit 0 ;;
 cp)
  if [[ $scenario == backup-copy-symlink && $2 == *.dump ]]; then
    ln -s "$fixture/permission-sentinel" "$3"
  elif [[ $scenario == backup-copy-directory && $2 == *.dump.json ]]; then
    mkdir -m 755 "$3"
  else
    cp "$fixture/backups/${2##*/}" "$3"
  fi
  exit 0 ;;
 exec) cat >/dev/null; printf '{"releaseLabel":"v0.1.0","sourceRevision":"%040d","migration":{"status":"available","appliedCount":1}}\n' 0 | sed 's/0000000000000000000000000000000000000000/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/';exit 0 ;;
 compose)
  [[ ${2:-} != version ]] || { echo 2.24.0;exit; }
  while [[ $1 != -f ]];do shift;done;compose_file=$2;shift 2
  if [[ ${1:-} == -f ]];then
   override=$2;shift 2
   [[ $scenario == postgres-readiness && $* == 'up -d --no-deps --no-build --pull never --wait --wait-timeout 30 postgres' ]] || exit 99
   grep -Fq 'test: [CMD-SHELL, "exit 1"]' "$override" || exit 99
   : > "$fixture/pg-target-unhealthy"
   printf 'container sd98-fixture-postgres-1 is unhealthy\n' >&2;exit 42
  fi
  if [[ " $* " == *' run '* && " $* " == *' --mount '* ]];then echo 'unknown flag: --mount (compose run)' >&2;exit 125;fi
  if [[ $scenario == status-safety || $scenario == status-offline ]];then
   [[ " $* " != *' run '* && " $* " != *'up '* && " $* " != *'stop '* && " $* " != *'rm '* ]] || { echo 'FAIL: status mutated Compose services' >&2;exit 95; }
  fi
  case "$*" in
   'rm -f -s app') : > "$fixture/app-removed";exit 0 ;;
   'stop app') : > "$fixture/app-stopped"; [[ $scenario != early-stop && $scenario != app-remove-fails ]] || exit 42; exit 0 ;;
   'up -d --no-deps --no-build --pull never --wait --wait-timeout 120 postgres') [[ ! -f $fixture/pg-target-unhealthy ]] || : > "$fixture/pg-reversed";exit 0 ;;
   'up -d --no-deps --no-build --pull never --wait --wait-timeout 180 app') exit 0 ;;
   'ps -q postgres') [[ $scenario == status-offline ]] || echo pg ;;
   'ps -q app') echo app ;;
   'config --hash postgres') echo 'postgres cfg' ;;
   'config --images postgres') echo scopesigma-release-postgres:source ;;
   *'cat "$PGDATA/PG_VERSION"'*) [[ $scenario != pg-major ]] && echo 18 || echo 17 ;;
   *psql*)
    query=$(cat)
    case "$query" in
     *pg_database_size*) echo 1048576 ;;
     *'json_agg(datname'*) echo '["scopesigma"]' ;;
     *json_build_object*datname*oid*)
      python3 - "$fixture" <<'CATALOG'
import pathlib,json,sys
p=pathlib.Path(sys.argv[1]);r=json.loads(next((p/'install/updates').glob('*/update.json')).read_text());a=r['restoreAttempts'][-1] if r['restoreAttempts'] else None
if a is None: print(json.dumps([dict(name='scopesigma',oid='100')]));sys.exit(0)
source=a['failedDatabase'] if (p/'preserved').exists() else 'scopesigma'
target='scopesigma' if (p/'promoted').exists() else a['targetDatabase']
print(json.dumps([dict(name=source,oid='100'),dict(name=target,oid='200')]))
CATALOG
      ;;
     *'rename to "scopesigma_failed_'*) : > "$fixture/preserved" ;;
     *'rename to scopesigma'*) : > "$fixture/promoted" ;;
     *'alter database'*|*'alter default privileges'*) : ;;
     *pg_stat_activity*) echo 0 ;;
     *) if [[ -f $fixture/role-changed && ! -f $fixture/old-roles-repaired ]];then printf '{"projects":[],"hashes":["%s"],"privileges":[["role","scopesigma_app",{"inherit":false}]]}\n' "$(printf 'b%.0s' {1..64})";exit;fi
     if [[ $scenario == repair-busy && -f $fixture/failure-observed && ! -f $fixture/repair-started ]];then printf '{"projects":[],"hashes":["%s"],"privileges":[["column","changed",null]]}\n' "$(printf 'b%.0s' {1..64})";exit;fi; hash=$(printf 'b%.0s' {1..64});[[ $scenario != prefix ]] || hash=$(printf 'e%.0s' {1..64});printf '{"projects":[],"hashes":["%s"],"privileges":[]}\n' "$hash" ;;
    esac ;;
   'run --rm --no-deps --pull never -T migrate') if [[ $scenario == resume ]];then if [[ $compose_file == */previous/compose.yaml || $(cat "$compose_file") == 'previous compose' ]];then : > "$fixture/old-roles-repaired";fi;exit 0;fi; : > "$fixture/repair-started";exit 42 ;;
   *'operations pnpm db:verify-roles') [[ $scenario == resume ]] || exit 99;exit 0 ;;
   'run -d --no-deps --pull never --name sd98-fixture-update-probe app') [[ $scenario == resume ]] || exit 99;echo probe;exit 0 ;;
   *'operations sh -c'*)
    [[ $scenario != restore-not-ready ]] || exit 42
    # Kernel rules under cap_drop ALL (D-220): root has no DAC_OVERRIDE or CHOWN, so
    # it can read neither a non-root operator's mode-700 copy nor chown in the volume;
    # the operations user (uid 1000) cannot traverse the operator's copy either.
    if [[ $* == *'/verified-copy'* && $* != *'exec pnpm db:restore'* ]];then
     echo 'Permission denied: only the operator (or the restore tool as caller uid) can read the private copy' >&2;exit 126
    fi
    if [[ $* == *'chown '* ]];then echo 'chown: Operation not permitted (cap_drop ALL)' >&2;exit 126;fi
    if [[ $* == *'cat > "$f.part"'* ]];then
     [[ " $* " != *' -u '* && " $* " != *' --user '* ]] || { echo 'rehydrate must run as the operations user that owns the volume' >&2;exit 126; }
     args=("$@");for i in "${!args[@]}";do [[ ${args[i]} == -c ]] && break;done
     script=${args[i+1]} name=${args[i+3]} sha=${args[i+4]}
     copies=("$fixture"/install/updates/*/restore/*/"$name")
     cat > "$fixture/stream"
     [[ -f ${copies[-1]} ]] && cmp -s "$fixture/stream" "${copies[-1]}" || { echo "rehydrate did not stream the operator copy of $name" >&2;exit 126; }
     # A one-shot cut in transit (Ctrl+C, engine hiccup): the receiver sees a short stream.
     if [[ -f $fixture/short-stream ]];then rm -f "$fixture/short-stream";head -c 5 "$fixture/stream" > "$fixture/stream.cut";mv "$fixture/stream.cut" "$fixture/stream";fi
     # Run the real receiver fragment with a fixture directory standing in for the backups volume.
     mkdir -p "$fixture/volume"
     sh -c "${script//\/backups\//$fixture/volume/}" sh "$name" "$sha" < "$fixture/stream" || exit 1
     printf '%s\n' "$name" >> "$fixture/rehydrated"
    fi
    if [[ $* == *'exec pnpm db:restore'* ]];then
     [[ " $* " == *" --user $(id -u):$(id -g) "* && " $* " == *' -e HOME=/tmp '* ]] || { echo 'restore requires caller uid and writable HOME without passwd entry' >&2;exit 126; }
     python3 - "$fixture" <<'RECEIPT'
import pathlib,json,sys
p=pathlib.Path(sys.argv[1]);record=next((p/'install/updates').glob('*/update.json'));r=json.loads(record.read_text());a=r['restoreAttempts'][-1];b=r['backup']
receipt=dict(formatVersion=1,status='PASS',backup=dict(filename=b['dumpFile'],sha256=b['sha256']),source=dict(databaseName='scopesigma'),target=dict(host='postgres',port=5432,databaseName=a['targetDatabase']),verification=dict(basis='STORED_DATA_V1',manifestSha256='d'*64,storedFactsSha256='e'*64),applicationRole=dict(name='scopesigma_app',verified=True))
f=record.parent/'restore'/str(a['attempt'])/(b['dumpFile']+'.restore-'+a['targetDatabase']+'-receipt.json');f.write_text(json.dumps(receipt));f.chmod(0o600)
RECEIPT
    fi
    exit 0 ;;
   *'operations pnpm db:backup') printf '{"status":"COMPLETE","dumpPath":"/backups/scopesigma-fixture.dump","metadataPath":"/backups/scopesigma-fixture.dump.json"}\n';exit 0 ;;
   *) echo "Unexpected compose $*" >&2;exit 99 ;;
  esac;exit 0 ;;
 *) echo "Unexpected Docker call: $*" >&2;exit 99 ;;
esac
DOCKER
chmod 755 "$fixture/bin/"*
reset_case() {
  rm -f "$fixture/app-stopped" "$fixture/app-removed"
  cp "$root/scripts/release/release-common.sh" "$fixture/bundle/release-common.sh"
  cp "$root/scripts/release/update.sh" "$fixture/bundle/update.sh"
  cp "$root/scripts/release/update-support.mjs" "$fixture/bundle/update-support.mjs"
  cp "$fixture/target-original.json" "$fixture/bundle/manifest.json"
  printf 'previous compose\n' > "$fixture/install/compose.yaml"
  printf '%s\n' "$1" > "$fixture/scenario";: > "$fixture/docker.log"
}
sums() { (cd "$fixture/bundle";sha256sum INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md compose.yaml cutover-scopesigma.sh images.tar install.sh manifest.json release-common.sh update-support.mjs update.sh > SHA256SUMS); }
if [[ ${1:-} == --recovery-only ]]; then
  source "$root/tests/release/update-recovery-stub-cases.sh"
  exit 0
fi
for scenario in same downgrade minimum prefix pg-major edited unhealthy test-bundle low-disk hook restore-not-ready;do
  reset_case "$scenario"
  case $scenario in
   same) change='m["version"]="0.1.0";m["tag"]="v0.1.0";m["label"]="v0.1.0"';expected='same version' ;;
   downgrade) change='m["version"]="0.0.9";m["tag"]="v0.0.9";m["label"]="v0.0.9"';expected='downgrade' ;;
   minimum) change='m["minimumUpdateFrom"]="0.1.1"';expected='intermediate release' ;;
   test-bundle) change='m["releaseStatus"]="NOT A RELEASE";m["tag"]=None';expected='--allow-test-bundle' ;;
   *) change='pass';expected='' ;;
  esac
  python3 - "$fixture/bundle/manifest.json" "$change" <<'PY'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());exec(sys.argv[2]);p.write_text(json.dumps(m,indent=2)+'\n')
PY
  case $scenario in
   prefix) expected='migration-prefix mismatch' ;;
   pg-major) expected='PostgreSQL major change' ;;
   edited) echo edited >> "$fixture/install/compose.yaml";expected='compose.yaml' ;;
   unhealthy) expected='unhealthy stack' ;;
   low-disk) expected='12 GiB plus' ;;
   hook) expected='Failure hooks require';;
   restore-not-ready) expected='not ready for confirmed restore';;
  esac
  sums
  if [[ $scenario == hook ]];then
    refuses "$expected" env PATH="$fixture/bin:$PATH" SCOPESIGMA_UPDATE_TEST_FAIL_AT=probe bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes
  else
    refuses "$expected" env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes
  fi
  if grep -E 'compose .* (stop|up|run) ' "$fixture/docker.log" | grep -v 'operations sh -c';then echo 'FAIL: preflight changed a running container';exit 1;fi
done
# A retained POSTGRES_DB other than scopesigma: the historical source Compose file pinned
# scopesigma (backup and snapshots), the target reads POSTGRES_DB (#713). Refuse before Docker.
cp "$fixture/install/.env" "$fixture/env-original"
for value in scopesigma_restore_1 "'scopesigma_restore_1'" '"other"' ' scopesigma_restore_1 ' 'scopesigma\nPOSTGRES_DB=scopesigma' 'export POSTGRES_DB=scopesigma_restore_1'; do
  reset_case retained-db-name
  # The historical release template, with the database name pinned.
  sed 's/\${POSTGRES_DB:-scopesigma}/scopesigma/g' "$fixture/bundle/compose.yaml" > "$fixture/install/compose.yaml"
  grep -q 'POSTGRES_DB' "$fixture/install/compose.yaml" && ! grep -Fq '${POSTGRES_DB' "$fixture/install/compose.yaml"
  if [[ $value == export* ]]; then printf '%s\n' "$value" >> "$fixture/install/.env"
  else printf "POSTGRES_DB=$value\n" >> "$fixture/install/.env"; fi
  sums
  refuses 'POSTGRES_DB in .env names a database other than scopesigma' env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes
  [[ ! -s $fixture/docker.log ]] || { cat "$fixture/docker.log"; echo 'FAIL: Docker ran before the database-name check'; exit 1; }
  [[ ! -e $fixture/install/updates ]] || [[ -z $(ls -A "$fixture/install/updates") ]]
  cp "$fixture/env-original" "$fixture/install/.env"
done
# The default name, retained or quoted, passes this check and reaches the next refusal.
for value in scopesigma "'scopesigma'" ''; do
  reset_case same
  printf "POSTGRES_DB=$value\n" >> "$fixture/install/.env"
  python3 - "$fixture/bundle/manifest.json" <<'PY'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());m["version"]="0.1.0";m["tag"]="v0.1.0";m["label"]="v0.1.0";p.write_text(json.dumps(m,indent=2)+'\n')
PY
  sums
  refuses 'same version' env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes
  cp "$fixture/env-original" "$fixture/install/.env"
done
printf 'PASS: update refuses a retained non-default POSTGRES_DB before Docker; the default name passes\n'
# D-220: WSL 2 is verified only with Docker Desktop's WSL 2 engine; every other WSL or
# Docker Desktop combination stays refused before any image is loaded.
platform_case() {
  local expected=$1 host=$2 os=$3 kernel=$4
  reset_case same
  printf '%s\n' "$host" > "$fixture/host-kernel"; printf '%s\n' "$os" > "$fixture/docker-os"; printf '%s\n' "$kernel" > "$fixture/docker-kernel"
  python3 - "$fixture/bundle/manifest.json" <<'PY'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());m["version"]="0.1.0";m["tag"]="v0.1.0";m["label"]="v0.1.0";p.write_text(json.dumps(m,indent=2)+'\n')
PY
  sums
  refuses "$expected" env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes
  if [[ $expected != 'same version' ]] && grep -q '^--context default load' "$fixture/docker.log"; then echo "FAIL: images loaded before platform refusal: $expected"; exit 1; fi
  rm -f "$fixture/host-kernel" "$fixture/docker-os" "$fixture/docker-kernel"
}
wsl2=6.6.87.2-microsoft-standard-WSL2
platform_case 'same version' "$wsl2" 'Docker Desktop' "$wsl2"
platform_case 'other Docker engines are NOT VERIFIED' "$wsl2" 'Ubuntu 24.04.3 LTS' "$wsl2"
platform_case 'other Docker engines are NOT VERIFIED' "$wsl2" 'Docker Desktop' 6.10.14-linuxkit
platform_case 'Docker Desktop is verified for updates only from a WSL 2' 6.8.0-90-generic 'Docker Desktop' 6.10.14-linuxkit
platform_case 'WSL 1 is NOT VERIFIED' 4.4.0-19041-Microsoft 'Docker Desktop' "$wsl2"
platform_case 'same version' 6.8.0-90-generic 'Ubuntu 24.04.3 LTS' 6.8.0-90-generic
printf 'PASS: update accepts Docker Desktop only from WSL 2 with its WSL 2 engine\n'
# D-220: on Docker Desktop/WSL 2 a local directory named like DockerRootDir is the distro's,
# not Docker Desktop's virtual disk, so it is never measured; native Linux still measures it.
mkdir -p "$fixture/distro-docker-root"
for platform in desktop-wsl native; do
  reset_case restore-not-ready
  printf '%s\n' "$fixture/distro-docker-root" > "$fixture/docker-root-dir"; : > "$fixture/df.log"
  if [[ $platform == desktop-wsl ]]; then printf '%s\n' "$wsl2" > "$fixture/host-kernel"; echo 'Docker Desktop' > "$fixture/docker-os"; printf '%s\n' "$wsl2" > "$fixture/docker-kernel"; fi
  sums
  refuses 'not ready for confirmed restore' env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes
  if [[ $platform == desktop-wsl ]]; then
    grep -Fq "Free space on Docker Desktop's virtual disk cannot be checked from WSL" "$fixture/output" || { cat "$fixture/output"; echo 'FAIL: missing Docker Desktop disk warning'; exit 1; }
    ! grep -Fq "$fixture/distro-docker-root" "$fixture/df.log" || { echo 'FAIL: measured the distro directory on Docker Desktop'; exit 1; }
  else
    grep -Fq "$fixture/distro-docker-root" "$fixture/df.log" || { echo 'FAIL: native Linux skipped the Docker disk check'; exit 1; }
  fi
  rm -f "$fixture/docker-root-dir" "$fixture/host-kernel" "$fixture/docker-os" "$fixture/docker-kernel"
done
printf 'PASS: Docker Desktop/WSL 2 skips the Docker disk check with a warning; native Linux measures it\n'
# An allowed test hook must reach the journalled update, not silently succeed.
reset_case backup
python3 - "$fixture/bundle/manifest.json" <<'PY'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());m['releaseStatus']='NOT A RELEASE';m['tag']=None;p.write_text(json.dumps(m,indent=2)+'\n')
PY
sums
refuses 'ROLLED_BACK' env PATH="$fixture/bin:$PATH" SCOPESIGMA_UPDATE_TEST_FAIL_AT=backup bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --allow-test-bundle --yes
# Release bundles cannot enable hooks, even with the test-bundle flag.
reset_case hook;sums
refuses 'Failure hooks require' env PATH="$fixture/bin:$PATH" SCOPESIGMA_UPDATE_TEST_FAIL_AT=probe bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle
reset_case integrity
printf '\nprintf tampered-helper-ran\\n\n' >> "$fixture/bundle/release-common.sh"
refuses 'Bundle checksum verification failed' env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes
! grep -q 'tampered-helper-ran' "$fixture/output" || { echo 'FAIL: unchecked helper executed';exit 1; }
[[ ! -s $fixture/docker.log ]] || { echo 'FAIL: Docker ran before checksums passed';exit 1; }

# A still-running project tool can commit after a read: never start an app on it.
reset_case backup-busy
rm -rf "$fixture/install/updates"
python3 - "$fixture/bundle/manifest.json" <<'PYCASE'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());m['releaseStatus']='NOT A RELEASE';m['tag']=None;p.write_text(json.dumps(m,indent=2)+'\n')
PYCASE
sums
refuses 'STOPPED_UNKNOWN_STATE' env PATH="$fixture/bin:$PATH" SCOPESIGMA_UPDATE_TEST_FAIL_AT=backup bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle
! grep -q 'up .* app$' "$fixture/docker.log" || { echo 'FAIL: app started while a writer tool was running';exit 1; }
# Bootstrap diagnostics must distinguish an unknown old revision from a failed v2 install.
cp "$fixture/install/manifest.json" "$fixture/source-original.json"
reset_case unknown-source
python3 - "$fixture/install/manifest.json" <<'PYCASE'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());m['revision']='f'*40;p.write_text(json.dumps(m,indent=2)+'\n')
PYCASE
sums
refuses 'Unknown v1 revision' env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes
cp "$fixture/source-original.json" "$fixture/install/manifest.json"
python3 - "$fixture/install/manifest.json" <<'PYCASE'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());m['formatVersion']=2;m['version']='0.1.0';p.write_text(json.dumps(m,indent=2)+'\n')
PYCASE
refuses 'installation.json for v2' env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes

cp "$fixture/source-original.json" "$fixture/install/manifest.json"
for scenario in repair-busy early-stop;do
 reset_case "$scenario";rm -rf "$fixture/install/updates";rm -f "$fixture/repair-started" "$fixture/failure-observed"
 python3 - "$fixture/bundle/manifest.json" <<'PYCASE'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());m['releaseStatus']='NOT A RELEASE';m['tag']=None;p.write_text(json.dumps(m,indent=2)+'\n')
PYCASE
 sums
 expected=STOPPED_UNKNOWN_STATE;[[ $scenario != early-stop ]] || expected=ROLLED_BACK
 refuses "$expected" env PATH="$fixture/bin:$PATH" SCOPESIGMA_UPDATE_TEST_FAIL_AT=backup bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle
 if [[ $scenario == repair-busy ]];then
  ! grep -q 'up .* app$' "$fixture/docker.log" || { echo 'FAIL: app started while grant repair was active';exit 1; }
  [[ -f $fixture/app-removed && -f $fixture/repair-started ]] || { echo 'FAIL: repair path/app removal was not exercised';exit 1; }
  python3 - "$fixture/install" <<'PYPROOF'
import json,pathlib,sys
r=json.loads(next((pathlib.Path(sys.argv[1])/'updates').glob('*/update.json')).read_text())
assert r['stateObservations'][0]['rule']=='REPAIR_PREVIOUS_GRANTS'
assert r['stateObservations'][-1]['rule']=='STOPPED_UNKNOWN_STATE'
PYPROOF
 fi
done


# A failed removal must identify both possible application container kinds.
reset_case app-remove-fails;rm -rf "$fixture/install/updates"
python3 - "$fixture/bundle/manifest.json" <<'PYCASE'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());m['releaseStatus']='NOT A RELEASE';m['tag']=None;p.write_text(json.dumps(m,indent=2)+'\n')
PYCASE
sums
refuses 'probe or app container could not be removed' env PATH="$fixture/bin:$PATH" SCOPESIGMA_UPDATE_TEST_FAIL_AT=backup bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle
! grep -q 'up .* app$' "$fixture/docker.log" || { echo 'FAIL: app started after failed removal';exit 1; }


# Failed target readiness must be a failing Compose operation, not a later hook.
reset_case postgres-readiness;rm -rf "$fixture/install/updates";mkdir "$fixture/backups"
python3 - "$fixture/bundle/manifest.json" "$fixture/backups" <<'PYCASE'
import json,pathlib,sys,hashlib
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());m['releaseStatus']='NOT A RELEASE';m['tag']=None;p.write_text(json.dumps(m,indent=2)+'\n')
b=pathlib.Path(sys.argv[2]);dump=b/'scopesigma-fixture.dump';dump.write_bytes(b'synthetic backup')
(b/'scopesigma-fixture.dump.json').write_text(json.dumps(dict(status='COMPLETE',backup=dict(filename=dump.name,bytes=dump.stat().st_size,sha256=hashlib.sha256(dump.read_bytes()).hexdigest()))))
PYCASE
sums
refuses 'ROLLED_BACK' env PATH="$fixture/bin:$PATH" SCOPESIGMA_UPDATE_TEST_FAIL_AT=postgres bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle
[[ -f $fixture/pg-target-unhealthy && -f $fixture/pg-reversed ]] || { echo 'FAIL: target readiness did not fail before reverse recreation';exit 1; }
python3 - "$fixture/install" <<'PYPROOF'
import json,pathlib,sys
r=json.loads(next((pathlib.Path(sys.argv[1])/'updates').glob('*/update.json')).read_text())
assert r['failure']['step']=='5' and r['failure']['exitCode']==42,r['failure']
assert 'completed' not in r['steps']['5'] and '6' not in r['steps']
assert r['backupVerified'] and r['outcome']=='ROLLED_BACK'
PYPROOF
printf 'PASS: failed PostgreSQL readiness reverses recreation before old app probes\n'

# A successful docker cp can still leave a pipe, a link or a directory. Refuse
# the copy before permissions or verification can touch anything it refers to.
cp "$fixture/bundle/manifest.json" "$fixture/test-update-manifest.json"
printf 'unchanged\n' > "$fixture/permission-sentinel"
chmod 644 "$fixture/permission-sentinel"
for scenario in backup-copy-symlink backup-copy-directory; do
 reset_case "$scenario"
 rm -rf "$fixture/install/updates"
 cp "$fixture/test-update-manifest.json" "$fixture/bundle/manifest.json"
 sums
 name=scopesigma-fixture.dump
 [[ $scenario != backup-copy-directory ]] || name+=.json
 refuses "Backup copy must be a regular file: $name" env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle
 [[ $(stat -c %a "$fixture/permission-sentinel") == 644 ]] || { echo 'FAIL: backup copy chmod followed a symlink'; exit 1; }
 python3 - "$fixture/install" <<'PYBACKUP'
import json,pathlib,sys
r=json.loads(next((pathlib.Path(sys.argv[1])/'updates').glob('*/update.json')).read_text())
assert r['failure']['step']=='2' and 'completed' not in r['steps']['2'],r['failure']
assert not r['backupVerified'],r
PYBACKUP
done

# The postgres hook is refused when the PostgreSQL image does not change (rollback would not recreate it).
reset_case postgres-same-image;rm -rf "$fixture/install/updates"
python3 - "$fixture/bundle/manifest.json" "$fixture/install/manifest.json" <<'PYCASE'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());s=json.loads(pathlib.Path(sys.argv[2]).read_text())
m['releaseStatus']='NOT A RELEASE';m['tag']=None;m['images']['postgres']['name']=s['images']['postgres']['name'];p.write_text(json.dumps(m,indent=2)+'\n')
PYCASE
sums
refuses 'requires a changed PostgreSQL image' env PATH="$fixture/bin:$PATH" SCOPESIGMA_UPDATE_TEST_FAIL_AT=postgres bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle
[[ ! -d $fixture/install/updates ]] || { echo 'FAIL: same-image postgres hook created an update record';exit 1; }
! grep -q ' stop app' "$fixture/docker.log" || { echo 'FAIL: same-image postgres hook stopped the app';exit 1; }
printf 'PASS: postgres hook refused without a PostgreSQL image change\n'

# Status is usable without the normal healthy-app preflight and changes no installation files.
reset_case status;sums
before=$(find "$fixture/install" -type f -exec sha256sum {} \; | sort)
env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" status > "$fixture/output" 2>&1 || { cat "$fixture/output";exit 1; }
after=$(find "$fixture/install" -type f -exec sha256sum {} \; | sort)
[[ $before == "$after" ]] || { echo 'FAIL: status changed installation files';exit 1; }
! grep -E '( load | compose .* (stop|up|run|rm) | rm )' "$fixture/docker.log" || { echo 'FAIL: status mutated Docker state';exit 1; }
printf 'PASS: status is read-only without a running healthy app\n'

# SIGKILL bypasses EXIT handling. Resume must use its own admission, skip the
# healthy-stack check, repeat the incomplete step and reach acceptance.
reset_case resume;rm -rf "$fixture/install/updates"
python3 - "$fixture/bundle/manifest.json" <<'PYCASE'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);m=json.loads(p.read_text());m['releaseStatus']='NOT A RELEASE';m['tag']=None;p.write_text(json.dumps(m,indent=2)+'\n')
PYCASE
sums
rc=0
env PATH="$fixture/bin:$PATH" SCOPESIGMA_UPDATE_TEST_KILL_AT=step-1-started bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle > "$fixture/output" 2>&1 || rc=$?
[[ $rc == 137 ]] || { cat "$fixture/output";echo 'FAIL: kill hook did not interrupt';exit 1; }
refuses 'Incomplete or stopped update' env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle
env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" resume --yes --allow-test-bundle > "$fixture/output" 2>&1 || { cat "$fixture/output";exit 1; }
grep -q 'SUCCESS' "$fixture/output" || { cat "$fixture/output";exit 1; }
printf 'PASS: resume reaches SUCCESS after SIGKILL at a journalled step\n'

# A fresh connection test is part of restore readiness, with no credential in argv.
grep -Fq 'connectionString:process.env.DATABASE_ADMIN_URL' "$fixture/docker.log" || { echo 'FAIL: restore readiness did not use the derived admin connection';exit 1; }
grep -Fq 'DATABASE_ADMIN_URL="${DATABASE_URL%/*}/postgres"' "$fixture/docker.log" || { echo 'FAIL: admin URL was not derived inside the container';exit 1; }
printf 'PASS: previous operations restore readiness connects with an in-container admin URL\n'
# --yes is never sufficient authority for data restore, even on a stopped record.
record=$(find "$fixture/install/updates" -name update.json)
update_id=$(basename "$(dirname "$record")")
printf false | node "$root/scripts/release/update-support.mjs" store "$fixture/install" "$fixture/bundle" "$update_id" ACCEPTED
node "$root/scripts/release/update-support.mjs" outcome "$fixture/install" "$fixture/bundle" "$update_id" STOPPED_NEEDS_DECISION >/dev/null
refuses 'Project name did not match' bash -c 'printf "wrong-project\n" | env PATH="$1:$PATH" bash "$2/update.sh" --install-dir "$3" --allow-test-bundle --yes restore "$4"' sh "$fixture/bin" "$fixture/bundle" "$fixture/install" "$update_id"
! grep -q 'operations sh -c DATABASE_ADMIN_URL=.*exec pnpm db:restore' "$fixture/docker.log" || { echo 'FAIL: invalid confirmation ran restore';exit 1; }
printf 'PASS: --yes never bypasses typed restore confirmation\n'
