#!/usr/bin/env bash
# Demo-only orchestration. All Node/PostgreSQL tooling runs in owned containers.
set -euo pipefail
umask 077
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'HELP'
Usage: scripts/demo/demo-instance.sh configure <clean-runtime-worktree> <3401-3499> [revision]
       scripts/demo/demo-instance.sh start | stop | status | snapshot <name>
       scripts/demo/demo-instance.sh set-start <name> | reset [name] | destroy
       scripts/demo/demo-instance.sh set-revision <revision>
Snapshots are immutable. demo-start is an alias selected with set-start.
The runtime revision is DEMO_REVISION in .env.demo (default fe69b66 when absent).
set-revision records a new revision only while the demo runtime is stopped and the
runtime worktree is already clean at that revision; run start afterwards to rebuild.
Destroy removes only this demo project's containers/network/database volume; keeps files.
HELP
}
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
config="$root/.env.demo"
project=scopesigma-dev-manager-demo-runtime
default_revision=fe69b66
mode=${1:-}; [[ $# -eq 0 ]] || shift
case "$mode" in --help|-h|'') usage; exit 0 ;; esac
# Refuse overrides before even inspecting Docker. Never source a dotenv as code.
[[ ${COMPOSE_PROJECT_NAME:-$project} == "$project" ]] || fail 'Refusing live, validation or unconfigured Compose project.'
[[ ${SCOPESIGMA_OPERATIONS_IMAGE:-$project-operations:local} == "$project-operations:local" ]] || fail 'Refusing live or unconfigured operations image.'
for key in COMPOSE_FILE COMPOSE_PROFILES DOCKER_HOST DOCKER_CONTEXT; do
  [[ ! -v $key ]] || fail "Unset $key; demo tooling uses the local default Docker context."
done
value() { awk -v key="$2" 'index($0,key "=")==1 {print substr($0,length(key)+2)}' "$1"; }
regular() { [[ -f $1 && ! -L $1 ]] || fail "Expected a regular non-symlink file: $1"; }
# A revision is a commit of this repository, resolved to its full id; never a dirty or unknown tree.
resolve_revision() {
  [[ $1 =~ ^[0-9a-f]{7,40}$ ]] || fail 'Revision must be a 7-40 character lowercase hexadecimal commit id.'
  git -C "$root" rev-parse --verify --quiet "$1^{commit}" || fail "Unknown revision: $1"
}
postgres_image_for() {
  local image
  image=$(git -C "$runtime" show "$1:compose.yaml" | awk '
    /^  postgres:$/ { service=1; next }
    /^  [^ ]/ { service=0 }
    service && /^    image: / { print $2 }
  ') || fail "Cannot read the PostgreSQL image at $1."
  # The original demo revision predates digest pinning. Keep its established pin.
  if [[ $image == postgres:18.6-alpine3.23 ]]; then
    image+=@sha256:f1031bf693d8d60b0a0380c51a3510607c7a93c7c1d18bf7af94a3a8dbeb40b8
  fi
  [[ $image =~ ^postgres:([1-9][0-9])\.[0-9]+(-[a-z0-9.]+)?@sha256:[a-f0-9]{64}$ ]] && (( BASH_REMATCH[1] >= 18 )) ||
    fail "Expected a pinned PostgreSQL 18 or later image at $1."
  printf '%s\n' "$image"
}
new_revision=''
if [[ $mode == configure ]]; then
  [[ $# == 2 || $# == 3 ]] || fail 'configure requires runtime-worktree and port, optionally a revision.'
  [[ ! -e $config && ! -L $config ]] || fail '.env.demo already exists; keep it or remove it deliberately to reconfigure.'
  runtime=$(cd -- "$1" && pwd -P)
  port=$2
  revision=$(resolve_revision "${3:-$default_revision}")
else
  regular "$config"
  runtime=$(value "$config" DEMO_WORKTREE)
  port=$(value "$config" DEMO_PORT)
  [[ $(value "$config" DEMO_PROJECT) == "$project" ]] || fail 'Refusing live, validation or unconfigured Compose project in .env.demo.'
  recorded=$(value "$config" DEMO_REVISION)
  revision=$(resolve_revision "${recorded:-$default_revision}")
  if [[ $mode == set-revision ]]; then
    [[ $# == 1 ]] || fail 'set-revision requires one revision.'
    new_revision=$(resolve_revision "$1")
    # The worktree checks below apply to the new revision; generated Compose keeps the recorded one.
  fi
fi
[[ $port =~ ^34[0-9]{2}$ && $port != 3400 ]] || fail 'Demo port must be 3401-3499, never 3000/3400.'
[[ ${SCOPESIGMA_PORT:-$port} == "$port" && ${PILOT_PORT:-$port} == "$port" ]] || fail 'Refusing unconfigured or live port (including 3000/3400).'
[[ $runtime == /* && $runtime != *[\'\"\$\`\\]* && $runtime != *$'\n'* && $(basename -- "$runtime") == manager-demo-runtime ]] || fail 'Use a path ending in manager-demo-runtime, without shell/YAML metacharacters.'
[[ -d $runtime && ! -L $runtime && $(cd -- "$runtime" && pwd -P) == "$runtime" && $runtime != "$root" ]] || fail 'Demo runtime must be a separate canonical directory.'
[[ $(git -C "$runtime" rev-parse --show-toplevel) == "$runtime" ]] || fail 'Runtime must be a Git worktree.'
[[ $(git -C "$runtime" rev-parse --git-common-dir) != .git ]] || fail 'Runtime must be a linked worktree.'
worktree_revision=${new_revision:-$revision}
[[ $(git -C "$runtime" rev-parse HEAD) == "$worktree_revision" && -z $(git -C "$runtime" status --porcelain) ]] || fail "Runtime must remain clean at the recorded revision ${worktree_revision:0:12}; refusing false About metadata."
postgres_image=$(postgres_image_for "$revision")
if [[ -n $new_revision ]]; then postgres_image_for "$new_revision" >/dev/null; fi
postgres_major=${postgres_image#postgres:}
postgres_major=${postgres_major%%.*}
regular "$runtime/.env"
awk '$0=="# scopesigma-isolated-dev-env" {found=1} END {exit !found}' "$runtime/.env" || fail 'Missing isolated environment marker.'
git -C "$runtime" check-ignore -q reports/private/ || fail 'Private evidence must be ignored.'
git -C "$root" check-ignore -q .env.demo || fail '.env.demo must be ignored.'
[[ $(value "$runtime/.env" COMPOSE_PROJECT_NAME) == "$project" ]] || fail 'Isolated .env project is not the configured demo project.'
[[ $(value "$runtime/.env" SCOPESIGMA_PORT) == "$port" ]] || fail 'Isolated .env port differs from the configured demo port.'
# Values are generated by isolated-dev-env.sh; restrict their alphabet before YAML/URL use.
for key in POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB APP_DB_USER APP_DB_PASSWORD PURGE_DB_USER PURGE_DB_PASSWORD SCOPESIGMA_UID SCOPESIGMA_GID; do
  item=$(value "$runtime/.env" "$key")
  [[ $item =~ ^[a-zA-Z0-9_]+$ ]] || fail "Missing or unsupported isolated .env value: $key"
  printf -v "$key" '%s' "$item"
done
[[ $SCOPESIGMA_UID =~ ^[0-9]+$ && $SCOPESIGMA_GID =~ ^[0-9]+$ ]] || fail 'Expected numeric isolated UID/GID.'
[[ $POSTGRES_DB == scopesigma ]] || fail 'Expected the isolated initial database scopesigma.'
[[ $(value "$runtime/.env" SCOPESIGMA_OPERATIONS_IMAGE) == "$project-operations:local" ]] || fail 'Refusing live or unconfigured operations image.'
# Directory components may never redirect private writes through a symlink.
# Checked on every invocation, including the backup directory bind-mounted into pilot.
for path in "$runtime/reports" "$runtime/reports/private" "$runtime/reports/private/demo" "$runtime/reports/private/backups"; do
  [[ ! -L $path ]] || fail 'Refusing symlink in private evidence path.'
  mkdir -p -- "$path"
  [[ $(cd -- "$path" && pwd -P) == "$path" ]] || fail "Private path escapes the demo runtime: $path"
done
# Exactly one worktree of this repository may own the fixed demo Compose project.
# NUL-delimited porcelain keeps paths with spaces intact; failures abort (pipefail).
worktrees=$(git -C "$runtime" worktree list --porcelain -z | tr '\0' '\n') || fail 'Cannot list Git worktrees.'
owners=0
while IFS= read -r line; do
  if [[ $line == 'worktree '*/manager-demo-runtime ]]; then owners=$((owners + 1)); fi
done <<< "$worktrees"
[[ $owners == 1 ]] || fail "Found $owners worktrees named manager-demo-runtime; exactly one may own $project."
private="$runtime/reports/private/demo"
volume_key=scopesigma_postgres_data
active_env="$private/active.env"
if [[ $postgres_major != 18 ]]; then
  volume_key="scopesigma_postgres${postgres_major}_data"
  active_env="$private/active-postgres${postgres_major}.env"
fi
[[ ! -L $private/lock ]] || fail 'Refusing lock symlink.'
mkdir -- "$private/lock" 2>/dev/null || fail 'Demo command already running (or stale reports/private/demo/lock; investigate before removal).'
restart=false
rollback_db=''
cleanup() {
  local code=$?
  trap - EXIT
  if [[ -n $rollback_db ]]; then
    printf 'DEMO_DATABASE=%s\n' "$rollback_db" > "$active_env"
    up_pilot >&2 || code=1
  elif "$restart"; then
    up_pilot >&2 || code=1
  fi
  rmdir -- "$private/lock"
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
if [[ $mode == configure ]]; then
  printf 'DEMO_WORKTREE=%s\nDEMO_PORT=%s\nDEMO_PROJECT=%s\nDEMO_REVISION=%s\n' "$runtime" "$port" "$project" "$revision" > "$config"
fi
[[ ! -L $active_env ]] || fail 'Refusing active database pointer symlink.'
if [[ ! -e $active_env ]]; then printf 'DEMO_DATABASE=scopesigma\n' > "$active_env"; fi
regular "$active_env"
database=$(value "$active_env" DEMO_DATABASE)
[[ $database == scopesigma || $database =~ ^scopesigma_restore_demo_[a-z0-9_]+$ ]] || fail 'Unconfigured demo database.'
compose_file="$private/compose.demo.yaml"
[[ ! -L $compose_file ]] || fail 'Refusing Compose symlink.'
# Generate the entire configuration: no external volumes, networks, live images,
# source bind mounts or inherited source Compose overrides can enter this project.
committed_at=$(git -C "$runtime" show -s --format=%cI HEAD)
cat > "$compose_file" <<YAML
name: $project
services:
  postgres:
    image: $project-postgres:local
    build:
      context: '$runtime'
      dockerfile_inline: |
        FROM ${postgres_image}
    environment:
      POSTGRES_USER: '$POSTGRES_USER'
      POSTGRES_PASSWORD: '$POSTGRES_PASSWORD'
      POSTGRES_DB: scopesigma
    volumes:
      - $volume_key:/var/lib/postgresql
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U $POSTGRES_USER -d postgres']
      interval: 2s
      timeout: 3s
      retries: 30
    restart: 'no'
  migrate:
    image: $project-migrate:local
    build:
      context: '$runtime'
      target: migration
      labels:
        org.scopesigma.demo.revision: '$revision'
    environment:
      DATABASE_URL: 'postgresql://$POSTGRES_USER:$POSTGRES_PASSWORD@postgres:5432/scopesigma'
      APPLICATION_DATABASE_URL: 'postgresql://$APP_DB_USER:$APP_DB_PASSWORD@postgres:5432/scopesigma'
      PURGE_DB_USER: '$PURGE_DB_USER'
      PURGE_DB_PASSWORD: '$PURGE_DB_PASSWORD'
    restart: 'no'
  pilot:
    image: $project-runtime:local
    build:
      context: '$runtime'
      target: runtime
      labels:
        org.scopesigma.demo.revision: '$revision'
    user: '$SCOPESIGMA_UID:$SCOPESIGMA_GID'
    init: true
    environment:
      DATABASE_URL: 'postgresql://$APP_DB_USER:$APP_DB_PASSWORD@postgres:5432/\${DEMO_DATABASE:?}'
      PURGE_DATABASE_URL: ''
      SCOPESIGMA_ADMIN_PASSWORD_HASH: ''
      SCOPESIGMA_ALLOWED_HOSTS: 'localhost,127.0.0.1,[::1]'
      SCOPESIGMA_TIME_ZONE: UTC
      SOURCE_REVISION: '$revision'
      SOURCE_COMMITTED_AT: '$committed_at'
      SOURCE_DIRTY: 'false'
      NODE_ENV: production
      HOME: /tmp
      BACKUP_DIRECTORY: /backups
    ports:
      - '127.0.0.1:$port:3000'
    volumes:
      - '$runtime/reports/private/backups:/backups'
    healthcheck:
      test: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:3000/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
      interval: 2s
      timeout: 5s
      retries: 30
      start_period: 10s
    restart: 'no'
  operations:
    image: $project-operations:local
    build:
      context: '$runtime'
      target: operations
      labels:
        org.scopesigma.demo.revision: '$revision'
    user: '$SCOPESIGMA_UID:$SCOPESIGMA_GID'
    environment:
      HOME: /tmp
      DATABASE_URL: 'postgresql://$POSTGRES_USER:$POSTGRES_PASSWORD@postgres:5432/\${DEMO_DATABASE:?}'
      DATABASE_ADMIN_URL: 'postgresql://$POSTGRES_USER:$POSTGRES_PASSWORD@postgres:5432/postgres'
      APPLICATION_DATABASE_URL: 'postgresql://$APP_DB_USER:$APP_DB_PASSWORD@postgres:5432/postgres'
      PURGE_DB_USER: '$PURGE_DB_USER'
      PURGE_DB_PASSWORD: '$PURGE_DB_PASSWORD'
      BACKUP_DIRECTORY: /demo
      SOURCE_REVISION: '$revision'
      SOURCE_DIRTY: 'false'
    volumes:
      - '$private:/demo'
    restart: 'no'
volumes:
  $volume_key:
YAML
# Isolate Compose from the caller and .env interpolation; all credentials stay in
# private files, never command arguments. Docker Desktop's default context is required.
dc() { env -i PATH="$PATH" HOME="${HOME:-/tmp}" DOCKER_CONTEXT=default docker compose --project-directory "$runtime" --env-file "$active_env" -p "$project" -f "$compose_file" "$@"; }
# Images must have been built from the recorded revision, or About would claim a revision the code is not.
# Images built before revision labels existed are accepted only for the original fe69b66 runtime.
image_revision_ok() {
  local service label
  for service in runtime operations; do
    label=$(docker image inspect -f '{{index .Config.Labels "org.scopesigma.demo.revision"}}' "$project-$service:local") || return 1
    [[ $label == "$revision" || ( $label == '<no value>' || -z $label ) && $revision == "$(git -C "$root" rev-parse "$default_revision^{commit}")" ]] || return 1
  done
}
up_pilot() {
  image_revision_ok || { printf 'Error: demo images are not built from %s; run start to rebuild.\n' "${revision:0:12}" >&2; return 1; }
  dc up -d --no-deps --pull never --wait pilot
}
# Existing project resources must belong to this runtime and generated config; names alone prove nothing.
own_label() { [[ $1 == "$runtime|$compose_file" ]]; }
# Discovery fails closed: a failed Docker query aborts instead of looking like absence.
labels='{{.Label "com.docker.compose.project.working_dir"}}|{{.Label "com.docker.compose.project.config_files"}}'
volume="${project}_${volume_key}"
found=$(docker ps -a --filter "label=com.docker.compose.project=$project" --format "$labels") || fail 'Cannot list demo containers.'
users=$(docker ps -a --filter "volume=$volume" --format "$labels") || fail 'Cannot list containers using the demo volume.'
volumes=$(docker volume ls -q --filter "name=^${volume}\$") || fail 'Cannot list Docker volumes.'
while IFS= read -r line; do
  [[ -z $line ]] || own_label "$line" || fail "Existing $project container belongs to another directory/config ($line); refusing."
done <<< "$found"$'\n'"$users"
if [[ -n $volumes ]]; then
  [[ $volumes == "$volume" ]] || fail "Unexpected volume match: $volumes"
  vlabel=$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$volume") || fail "Cannot inspect $volume."
  [[ $vlabel == "$project" ]] || fail "Volume $volume is not owned by $project; refusing."
fi
# Commands that run operations code and then restart the runtime check image revisions before any side effect.
case "$mode" in
  reset|snapshot) image_revision_ok || fail "Demo images are not built from ${revision:0:12}; run start to rebuild." ;;
esac
# JSON/files/SQL processing uses only the demo operations image, never host pnpm/Node.
node_op() { dc run --rm -T --no-deps --pull never operations node --input-type=module - "$@"; }
state() {
  node_op "$1" <<'JS'
import pg from 'pg';
const client = new pg.Client({connectionString: process.env.DATABASE_URL.replace(/\/[^/]+$/, '/'+process.argv[2])});
await client.connect();
try {
  await client.query('begin isolation level repeatable read read only');
  const tables = (await client.query("select schemaname,tablename from pg_tables where schemaname in ('public','drizzle') order by schemaname,tablename")).rows;
  const counts = [];
  const quote = s => '"'+s.replaceAll('"','""')+'"';
  for (const t of tables) {
    const {rows} = await client.query(`select count(*)::text as count from ${quote(t.schemaname)}.${quote(t.tablename)}`);
    counts.push({schema:t.schemaname, name:t.tablename, rowCount:rows[0].count});
  }
  const projects = (await client.query('select code,change_sequence from public.projects order by code')).rows;
  console.log(JSON.stringify({projects,tables:counts},null,2));
  await client.query('commit');
} finally { await client.end(); }
JS
}
probe() {
  # Compare with the clean recorded runtime's journal, including post-V0 migrations.
  local expected_migrations
  expected_migrations=$(awk '/"idx"[[:space:]]*:/ { count++ } END { print count+0 }' "$runtime/drizzle/meta/_journal.json")
  [[ $expected_migrations -gt 0 ]] || fail 'The demo runtime migration journal is empty.'
  dc exec -T pilot node --input-type=module - "$revision" "$expected_migrations" <<'JS'
const r = await fetch('http://127.0.0.1:3000/api/about');
if (!r.ok) throw Error('About HTTP '+r.status);
const a = await r.json();
console.log(JSON.stringify(a,null,2));
if (a.sourceRevision !== process.argv[2] || a.sourceDirty !== 'false' || a.migration.status !== 'available' || a.migration.appliedCount !== Number(process.argv[3])) throw Error('Unexpected demo source/migration metadata');
JS
}
valid_name() { [[ $1 =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$ && $1 != demo-start ]] || fail 'Use a simple snapshot name (1-48 letters, digits, _ or -); demo-start is reserved for the alias.'; }
resolve_snapshot() {
  name=$1
  if [[ $name == demo-start ]]; then regular "$private/demo-start"; name=$(cat "$private/demo-start"); fi
  valid_name "$name"
  snapshot="$private/snapshots/$name"
  [[ -d $snapshot && ! -L $snapshot && ! -L $private/snapshots ]] || fail 'Snapshot missing or unsafe.'
  regular "$snapshot/receipt.json"
}
case "$mode" in
  configure)
    printf 'Configured %s at http://127.0.0.1:%s; runtime %s at %s\n' "$project" "$port" "$runtime" "$revision"
    ;;
  set-revision)
    # Only while stopped: a running runtime would keep reporting the previous revision.
    running=$(dc ps --status running -q pilot) || fail 'Cannot query the demo runtime state.'
    [[ -z $running ]] || fail 'Stop the demo before set-revision.'
    tmp="$config.new"
    [[ ! -e $tmp && ! -L $tmp ]] || fail "Remove stale $tmp first."
    printf 'DEMO_WORKTREE=%s\nDEMO_PORT=%s\nDEMO_PROJECT=%s\nDEMO_REVISION=%s\n' "$runtime" "$port" "$project" "$new_revision" > "$tmp"
    mv -f -- "$tmp" "$config"
    printf 'DEMO_REVISION %s -> %s; run start to rebuild and probe.\n' "$revision" "$new_revision"
    ;;
  start)
    [[ $# == 0 ]] || fail 'start takes no arguments.'
    dc build postgres migrate operations pilot
    dc up -d --no-deps --pull never --wait postgres
    dc run --rm -T --no-deps --pull never migrate
    up_pilot
    probe
    ;;
  stop)
    [[ $# == 0 ]] || fail 'stop takes no arguments.'
    dc stop
    printf 'Stopped only %s; database volume, snapshots and images retained.\n' "$project"
    ;;
  status)
    [[ $# == 0 ]] || fail 'status takes no arguments.'
    printf 'Project: %s\nURL: http://127.0.0.1:%s\nRuntime: %s\nDatabase: %s\n' "$project" "$port" "$runtime" "$database"
    dc ps -a
    probe
    state "$database"
    ;;
  snapshot)
    [[ $# == 1 ]] || fail 'snapshot requires a name.'
    name=$1; valid_name "$name"
    [[ ! -L $private/snapshots ]] || fail 'Refusing snapshots symlink.'
    mkdir -p -- "$private/snapshots"
    mkdir -- "$private/snapshots/$name" || fail 'Snapshot exists; use a new name.'
    # No writes between dump and project/count receipt. Always restart on failure.
    [[ -n $(dc ps --status running -q pilot) ]] || fail 'Start the demo before snapshot.'
    probe > "$private/snapshots/$name/about.json"
    restart=true
    dc stop pilot
    dc run --rm -T --no-deps --pull never -e BACKUP_DIRECTORY="/demo/snapshots/$name" operations pnpm db:backup > "$private/snapshots/$name/backup.log" 2>&1
    state "$database" > "$private/snapshots/$name/state.json"
    node_op "$name" <<'JS'
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
const dir='/demo/snapshots/'+process.argv[2];
const dumps=fs.readdirSync(dir).filter(n=>n.endsWith('.dump'));
if(dumps.length!==1) throw Error('Expected exactly one verified dump');
const dump=dumps[0], m=JSON.parse(fs.readFileSync(dir+'/'+dump+'.json'));
const sha=crypto.createHash('sha256').update(fs.readFileSync(dir+'/'+dump)).digest('hex');
if(m.status!=='COMPLETE'||m.backup.sha256!==sha||m.backup.filename!==dump) throw Error('Unverified backup');
const state=JSON.parse(fs.readFileSync(dir+'/state.json'));
const expected=m.manifest.tables.map(t=>({schema:t.schema,name:t.name,rowCount:String(t.rowCount)}));
if(JSON.stringify(expected)!==JSON.stringify(state.tables)) throw Error('Snapshot count receipt differs from backup');
const receipt={formatVersion:1,name:process.argv[2],dump,sha256:sha,metadataSha256:crypto.createHash('sha256').update(fs.readFileSync(dir+'/'+dump+'.json')).digest('hex'),...state};
fs.writeFileSync(path.join(dir,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});
console.log(JSON.stringify(receipt,null,2));
JS
    printf 'Snapshot: %s\n' "$private/snapshots/$name/receipt.json"
    ;;
  set-start)
    [[ $# == 1 ]] || fail 'set-start requires a snapshot name.'
    resolve_snapshot "$1"
    [[ ! -L $private/demo-start ]] || fail 'Refusing demo-start symlink.'
    printf '%s\n' "$name" > "$private/demo-start"
    printf 'demo-start -> %s\n' "$name"
    ;;
  reset)
    [[ $# -le 1 ]] || fail 'reset takes at most one snapshot name.'
    resolve_snapshot "${1:-demo-start}"
    # Verify receipt and artifacts before stopping any runtime or restoring anything.
    dump=$(node_op "$name" <<'JS'
import fs from 'node:fs'; import crypto from 'node:crypto';
const dir='/demo/snapshots/'+process.argv[2], r=JSON.parse(fs.readFileSync(dir+'/receipt.json'));
if(r.name!==process.argv[2]||!/^scopesigma-[a-zA-Z0-9-]+\.dump$/.test(r.dump)) throw Error('Invalid snapshot receipt');
for (const [name,sha] of [[r.dump,r.sha256],[r.dump+'.json',r.metadataSha256]]) {
 const p=dir+'/'+name;
 if(!fs.lstatSync(p).isFile()||crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')!==sha) throw Error('Snapshot checksum mismatch');
}
const m=JSON.parse(fs.readFileSync(dir+'/'+r.dump+'.json'));
if(JSON.stringify(r.tables)!==JSON.stringify(m.manifest.tables.map(t=>({schema:t.schema,name:t.name,rowCount:String(t.rowCount)})))) throw Error('Receipt count mismatch');
console.log(r.dump);
JS
)
    stamp=$(date -u +%Y%m%dt%H%M%S)_${RANDOM}_${RANDOM}
    target="scopesigma_restore_demo_$stamp"
    evidence="$private/reset-$stamp"
    mkdir -- "$evidence"
    dc run --rm -T --no-deps --pull never operations pnpm db:restore -- "/demo/snapshots/$name/$dump" --database "$target" > "$evidence/restore.log" 2>&1
    node_op "$target" <<'JS' > "$evidence/schema.log" 2>&1
import {spawnSync} from 'node:child_process';
process.env.DATABASE_URL=process.env.DATABASE_URL.replace(/\/[^/]+$/, '/'+process.argv[2]);
const result=spawnSync('pnpm',['db:verify'],{env:process.env,stdio:'inherit'});
process.exit(result.status ?? 1);
JS
    state "$target" > "$evidence/state.json"
    node_op "$name" "reset-$stamp" <<'JS'
import fs from 'node:fs';
const expected=JSON.parse(fs.readFileSync('/demo/snapshots/'+process.argv[2]+'/receipt.json'));
const actual=JSON.parse(fs.readFileSync('/demo/'+process.argv[3]+'/state.json'));
if(JSON.stringify(expected.projects)!==JSON.stringify(actual.projects)||JSON.stringify(expected.tables)!==JSON.stringify(actual.tables)) throw Error('Restored projects/sequences/table counts differ');
console.log(JSON.stringify(actual,null,2));
JS
    rollback_db=$database
    dc stop pilot
    printf 'DEMO_DATABASE=%s\n' "$target" > "$active_env"
    up_pilot
    probe > "$evidence/about.json"
    # Confirm the post-cutover HTTP project list, including hidden projects.
    dc exec -T pilot node --input-type=module - <<'JS' > "$evidence/projects-http.json"
const r=await fetch('http://127.0.0.1:3000/api/projects');
if(!r.ok) throw Error('Project list HTTP '+r.status);
console.log(JSON.stringify(await r.json(),null,2));
JS
    state "$target" > "$evidence/post-state.json"
    node_op "$name" "reset-$stamp" <<'JS'
import fs from 'node:fs';
const expected=JSON.parse(fs.readFileSync('/demo/snapshots/'+process.argv[2]+'/receipt.json'));
const actual=JSON.parse(fs.readFileSync('/demo/'+process.argv[3]+'/post-state.json'));
const http=JSON.parse(fs.readFileSync('/demo/'+process.argv[3]+'/projects-http.json'));
const httpProjects=http.map(p=>({code:p.code,change_sequence:String(p.changeSequence)}));
if(JSON.stringify(expected.projects)!==JSON.stringify(httpProjects)) throw Error('HTTP project list/sequences mismatch');
if(JSON.stringify(expected.projects)!==JSON.stringify(actual.projects)||JSON.stringify(expected.tables)!==JSON.stringify(actual.tables)) throw Error('Post-cutover state mismatch');
fs.writeFileSync('/demo/'+process.argv[3]+'/PASS','Projects, change sequences and all table counts match. db:restore verified stored facts.\n',{flag:'wx'});
JS
    rollback_db=''
    cat "$evidence/about.json"
    printf 'RESET PASS: %s -> %s\nEvidence: %s\nPrevious database retained: %s\n' "$name" "$target" "$evidence" "$database"
    ;;
  destroy)
    [[ $# == 0 ]] || fail 'destroy takes no arguments.'
    dc down --volumes --remove-orphans
    printf 'DEMO_DATABASE=scopesigma\n' > "$active_env"
    # File evidence and images intentionally retained for recreation/D7 transfer.
    printf 'Destroyed only %s; private snapshots and images retained.\n' "$project"
    ;;
  *) usage >&2; fail 'Unknown command.' ;;
esac
