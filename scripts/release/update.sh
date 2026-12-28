#!/usr/bin/env bash
# Offline updates of a release installation. No automatic data restore.
# shellcheck disable=SC2015,SC2016 # Intentional guarded conditions and programs expanded inside containers.
set -euo pipefail
set +x
umask 077
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
install_dir=${HOME:-/tmp}/scopesigma
yes=false allow_test=false command=update rollback_requested=false recovery_id=
while (( $# )); do
  case "$1" in
    --install-dir) [[ $# -ge 2 ]] || fail '--install-dir requires a value.'; install_dir=$2; shift 2 ;;
    restore|status|resume) [[ $command == update ]] || fail 'Choose one recovery command.'; command=$1; shift
      if [[ $command == restore ]]; then [[ $# -gt 0 && $1 != --* ]] || fail 'restore requires an update ID.'; recovery_id=$1; shift; fi ;;
    --rollback) [[ $command == resume ]] || fail '--rollback: not available in this release without resume.'; rollback_requested=true; shift ;;
    --yes) yes=true; shift ;;
    --allow-test-bundle) allow_test=true; shift ;;
    --help|-h) printf 'Usage: ./update.sh --install-dir <directory> [--yes] [--allow-test-bundle] [status | resume [--rollback] | restore <update-id>]\nCut-over installations keep their existing directory (usually ~/scopedelta); pass --install-dir <existing dir>.\n'; exit 0 ;;
    *) fail "$1: not available in this release." ;;
  esac
done
(( BASH_VERSINFO[0] >= 4 )) || fail 'Bash 4 or newer is required.'
bundle=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
cd -- "$bundle"
# Bootstrap is deliberately self-contained. Neither a helper nor an image runs
# until every allowed file has passed its checksum. Checksums detect corruption;
# operators must still verify the outer archive checksum from the release page.
allowed=(INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md compose.yaml cutover-scopesigma.sh images.tar install.sh manifest.json release-common.sh update-support.mjs update.sh)
for file in SHA256SUMS "${allowed[@]}"; do
  [[ -f $file && ! -L $file ]] || fail "Missing regular bundle file: $file"
done
names=$(LC_ALL=C awk '
 /^  "files": \[$/ {if(active||seen++) bad=1; active=1; next}
 active && /^  \],$/ {active=0; end++; next}
 active { if($0 !~ /^    "[A-Za-z0-9][A-Za-z0-9._-]*",?$/) bad=1; name=$0; sub(/^    "/,"",name); sub(/",?$/,"",name); print name }
 END {exit !(seen==1&&end==1&&!active&&!bad)}' manifest.json) || fail 'Invalid fixed bundle allowlist.'
[[ $names == "$(printf '%s\n' "${allowed[@]}")" ]] || fail 'Manifest files differ from the fixed bundle allowlist.'
[[ $(tail -c 1 SHA256SUMS | od -An -tu1 | tr -d ' \n') == 10 ]] || fail 'Invalid SHA256SUMS.'
LC_ALL=C awk -v names="$names" '
 BEGIN {n=split(names,a,"\n");for(i=1;i<=n;i++)allowed[a[i]]=1}
 {count++;h=substr($0,1,64);f=substr($0,67);if(length(h)!=64||h~/[^0-9a-f]/||substr($0,65,2)!="  "||!(f in allowed)||seen[f]++)bad=1}
 END {exit !(count==n&&!bad)}' SHA256SUMS || fail 'SHA256SUMS differs from the fixed bundle allowlist.'
sha256sum --check --strict SHA256SUMS || fail 'Bundle checksum verification failed.'
# shellcheck source=scripts/release/release-common.sh
source "$bundle/release-common.sh"
validate_checksums
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || fail 'Linux x86_64 is required; Windows/macOS are NOT VERIFIED.'
# D-220: WSL 2 is verified only together with Docker Desktop's WSL 2 engine (checked below).
host_kernel=$(uname -r)
[[ $host_kernel != *[Mm]icrosoft* || $host_kernel == *-microsoft-standard-WSL2* ]] || fail 'WSL 1 is NOT VERIFIED for updates; use a WSL 2 distribution.'
for tool in docker flock stat id df awk sha256sum cp mv mktemp chmod date; do command -v "$tool" >/dev/null || fail "Missing prerequisite: $tool"; done
[[ -z ${DOCKER_HOST:-} && -z ${DOCKER_CONTEXT:-} && -z ${DOCKER_CONFIG:-} ]] || fail 'Unset DOCKER_HOST, DOCKER_CONTEXT and DOCKER_CONFIG.'
while IFS= read -r key; do
  case "$key" in
    SCOPESIGMA_UPDATE_TEST_FAIL_AT|SCOPESIGMA_UPDATE_TEST_KILL_AT) ;;
    COMPOSE_*|SCOPESIGMA_*|POSTGRES_*|APP_DB_*|PURGE_DB_*|DATABASE_URL|APPLICATION_DATABASE_URL|PURGE_DATABASE_URL|SOURCE_*) fail "Unset exported override $key; updates use only the installation .env." ;;
  esac
done < <(compgen -e)
[[ -d $install_dir && ! -L $install_dir ]] || fail 'Installation directory must be a real directory.'
install_dir=$(cd -- "$install_dir" && pwd -P)
[[ $install_dir != *[:,$'\r\n']* ]] || fail 'Unsupported installation path.'
[[ $(stat -c %u "$install_dir") == "$(id -u)" && $(stat -c %a "$install_dir") == 700 ]] || fail 'Installation directory must be caller-owned, mode 700.'
for file in .env compose.yaml manifest.json INSTALL.md; do
  [[ -f $install_dir/$file && ! -L $install_dir/$file && $(stat -c %u "$install_dir/$file") == "$(id -u)" ]] || fail "Missing caller-owned regular installation file: $file"
done
[[ $(stat -c %a "$install_dir/.env") == 600 ]] || fail '.env must have mode 600.'
[[ ! -L $install_dir/.update.lock ]] || fail 'Refusing symlink .update.lock.'
if [[ $command != status ]]; then
  exec 9>"$install_dir/.update.lock"
  flock -n 9 || fail 'Another update holds .update.lock.'
fi
project=$(awk 'index($0,"COMPOSE_PROJECT_NAME=")==1 {print substr($0,22)}' "$install_dir/.env")
[[ $project =~ ^[a-z0-9][a-z0-9_-]{0,62}$ ]] || fail 'Invalid or duplicate COMPOSE_PROJECT_NAME in .env.'
# The updater backs up, migrates and checks only the default database scopesigma, and older
# Compose files pin that name. The release Compose file reads POSTGRES_DB from .env (#713), so a
# retained other name would migrate a database the backup never covered: refuse before Docker.
mapfile -t db_names < <(awk '/^[[:space:]]*(export[[:space:]]+)?POSTGRES_DB[[:space:]]*=/ {sub(/^[^=]*=/,"");print}' "$install_dir/.env")
db_name=${db_names[0]:-}
db_name=${db_name#"${db_name%%[![:space:]]*}"}; db_name=${db_name%"${db_name##*[![:space:]]}"}
[[ ${#db_name} -ge 2 && ( $db_name == \'*\' || $db_name == \"*\" ) ]] && db_name=${db_name:1:-1}
[[ ${#db_names[@]} -le 1 && ( -z $db_name || $db_name == scopesigma ) ]] || fail 'POSTGRES_DB in .env names a database other than scopesigma (or is set twice). update.sh backs up and migrates only scopesigma, so it would migrate a different database than it backs up. If the running database is scopesigma, remove POSTGRES_DB from .env; an installation cut over to a restore-era database name cannot use update.sh yet. Nothing was changed.'
if [[ $command == update ]]; then
# Reject edited configuration before Compose can evaluate it or load target images.
compose_sha=$(sha256sum < "$install_dir/compose.yaml"); compose_sha=${compose_sha%% *}
installed_format=$(awk -F ': *' '/"formatVersion":/ {gsub(/[,[:space:]]/,"",$2);print $2}' "$install_dir/manifest.json")
if [[ $installed_format == 2 ]]; then
  [[ -f $install_dir/installation.json && ! -L $install_dir/installation.json ]] || fail 'Missing regular installation.json for v2 installation (possible failed install); refusing update.'
  trusted_sha=$(awk -F '"' '/"composeSha256":/ {print $4}' "$install_dir/installation.json")
  [[ $trusted_sha =~ ^[0-9a-f]{64}$ ]] || fail 'Invalid compose identity in installation.json.'
elif [[ $installed_format == 1 ]]; then
  installed_revision=$(awk -F '"' '/"revision":/ {print $4}' "$install_dir/manifest.json")
  trusted_sha=$(awk -F '"' -v rev="$installed_revision" '
    /"revision":/ {match_revision=($4==rev)}
    match_revision && /"composeSha256":/ {print $4;match_revision=0}' "$bundle/manifest.json")
  [[ $trusted_sha =~ ^[0-9a-f]{64}$ ]] || fail 'Unknown v1 revision; the target bundle cannot identify this installation.'
else
  fail 'Unsupported or malformed installed manifest formatVersion.'
fi
[[ $compose_sha == "$trusted_sha" ]] || fail 'Installed compose.yaml was edited; local edits are not supported.'
fi
docker_cmd info >/dev/null 2>&1 || fail 'Docker Engine daemon is not reachable.'
docker_os=$(docker_cmd info --format '{{.OperatingSystem}}') docker_kernel=$(docker_cmd info --format '{{.KernelVersion}}')
docker_desktop_wsl=false
if [[ $host_kernel == *-microsoft-standard-WSL2* ]]; then
  [[ $docker_os == *'Docker Desktop'* && $docker_kernel == *-microsoft-standard-WSL2* ]] || fail 'In WSL 2, updates are verified only with Docker Desktop and its WSL 2 engine; other Docker engines are NOT VERIFIED.'
  docker_desktop_wsl=true
else
  [[ $docker_os != *'Docker Desktop'* ]] || fail 'Docker Desktop is verified for updates only from a WSL 2 distribution on Windows; native Engine is required elsewhere.'
fi
version_at_least "$(docker_cmd version --format '{{.Server.Version}}')" 24.0.0 || fail 'Docker Engine >=24.0 is required.'
version_at_least "$(docker_cmd compose version --short)" 2.24.0 || fail 'Docker Compose >=2.24 is required.'
if [[ $command != status ]]; then
  printf 'Loading verified target images; loaded images remain after a preflight refusal.\n'
  docker_cmd load --input "$bundle/images.tar"
fi
runtime_image=$(awk -F "'" '/^  app:/ {app=1;next} app && /image:/ {print $2;exit}' "$bundle/compose.yaml")
[[ $runtime_image =~ ^scopesigma-release-runtime:[A-Za-z0-9._-]+$ ]] || fail 'Invalid target runtime image.'
manifest_args=()
if [[ $command == status ]];then metadata_readonly=,readonly;manifest_args=(--anonymous);fi
manifest_info=$(validate_manifest "${manifest_args[@]}") || fail 'Cannot validate target manifest.'
mapfile -t manifest_fields <<< "$manifest_info"
for image_record in "${manifest_fields[@]:5}"; do
  image=${image_record%% *}
  [[ $(docker_cmd image inspect --format '{{.Os}}/{{.Architecture}}' "$image") == linux/amd64 ]] || fail "Loaded image must be linux/amd64: $image"
  printf 'Loaded: %s\n' "$image"
done
[[ ${manifest_fields[2]} == RELEASE || $allow_test == true ]] || fail 'NOT A RELEASE requires --allow-test-bundle (automated testing only).'
if [[ -n ${SCOPESIGMA_UPDATE_TEST_FAIL_AT:-}${SCOPESIGMA_UPDATE_TEST_KILL_AT:-} ]]; then
  [[ ${manifest_fields[2]} == 'NOT A RELEASE' && $allow_test == true ]] || fail 'Failure hooks require NOT A RELEASE and --allow-test-bundle.'
  [[ -z ${SCOPESIGMA_UPDATE_TEST_KILL_AT:-} || ${SCOPESIGMA_UPDATE_TEST_KILL_AT} =~ ^(step-[1-9]-(started|completed)|step-4-first-file|restore-(created|passed|preserved|promoted))$ ]] || fail 'Unknown interruption hook.'
  case "${SCOPESIGMA_UPDATE_TEST_FAIL_AT:-}" in ''|backup|postgres|after-migration|provision|column-grant|lost-commit|probe|rollback-probe|after-acceptance) ;; *) fail 'Unknown failure hook.' ;; esac
fi
metadata() {
  # Docker -i pumps stdin even if the helper never reads it. Only data-consuming
  # operations may attach the caller's input; others must preserve confirmation.
  local input=/dev/null
  case "$1" in init|store|classify|continuity|target-check|backup-name|overrides|admit|plan-fields|print-plan|image-cleanup|status|restore-admit|restore-attempt|restore-identities|restore-action|restore-check|resume-reconcile) input=/dev/stdin ;; esac
  docker_cmd run --rm --pull never -i --network none --user "$(id -u):$(id -g)" --entrypoint node \
    --mount "type=bind,src=$install_dir,dst=/installation${metadata_readonly:-}" --mount "type=bind,src=$bundle,dst=/bundle,readonly" \
    "$runtime_image" /bundle/update-support.mjs "$1" /installation /bundle "${@:2}" < "$input"
}
compgen -e | metadata overrides
compose() {
  docker_cmd compose --project-directory "$install_dir" --env-file "$install_dir/.env" \
    --project-name "$project" -f "$install_dir/compose.yaml" "$@"
}
psql_query() { compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U scopesigma_owner -d scopesigma -Atq; }
# One read transaction for canonical schema, grants and project sequence facts.
snapshot() { metadata snapshot-sql | psql_query; }
phase=initializing prepared=false accepted=false probe_started=false copy_created=false
hook() {
  [[ ${SCOPESIGMA_UPDATE_TEST_FAIL_AT:-} != "$1" ]] || { printf 'Forced test failure: %s\n' "$1" >&2; return 1; }
}
interrupt_hook() {
  [[ ${SCOPESIGMA_UPDATE_TEST_KILL_AT:-} != "$1" ]] || { printf 'Test interruption: %s\n' "$1" >&2; kill -KILL "$$"; }
}
step() { phase=$1; metadata step "$update_id" "$1" "$2"; interrupt_hook "step-$1-$2"; }
completed() {
  [[ $command == resume ]] && { "$accepted" && (( $1 < 8 )) || [[ $(metadata completed "$update_id" "$1") == true ]]; }
}
store() { metadata store "$update_id" "$1"; }
old_compose() {
  if "$prepared"; then
    docker_cmd compose --project-directory "$install_dir" --env-file "$update_dir/previous/.env" --project-name "$project" -f "$update_dir/previous/compose.yaml" "$@"
  else compose "$@"; fi
}
probe_app() {
  # Program text is bounded; arbitrarily large project facts use stdin.
  printf '%s' "${5:-null}" | docker_cmd exec -i "$1" node --input-type=module -e "$(cat "$bundle/update-support.mjs")" probe "$2" "$3" "$4"
}
remove_probe() {
  if "$probe_started"; then
    if docker_cmd inspect "${project}-update-probe" >/dev/null 2>&1; then
      docker_cmd rm -f "${project}-update-probe" >/dev/null || return 1
    fi
    probe_started=false
  fi
}
oneoff_ids() {
  local upper lower
  upper=$(docker_cmd ps -aq --no-trunc --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.oneoff=True') || return 1
  lower=$(docker_cmd ps -aq --no-trunc --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.oneoff=true') || return 1
  printf '%s\n%s\n' "$upper" "$lower" | LC_ALL=C sort -u | awk 'NF'
}
no_active_writers() {
  local ids container running remaining active current_pg
  ids=$(oneoff_ids) || return 1
  for container in $ids; do
    running=$(docker_cmd inspect --format '{{.State.Running}}' "$container") || return 1
    [[ $running == false ]] || return 1
    docker_cmd rm "$container" >/dev/null || return 1
  done
  remaining=$(oneoff_ids) || return 1
  [[ -z $remaining ]] || return 1
  active=$(docker_cmd ps -q --no-trunc --filter "label=com.docker.compose.project=$project") || return 1
  current_pg=$(compose ps -q postgres) || return 1
  [[ -n $current_pg && $active == "$current_pg" ]]
}
remove_app_containers() {
  local ids container remaining
  ids=$(docker_cmd ps -aq --no-trunc --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.service=app') || return 1
  for container in $ids; do docker_cmd rm -f "$container" >/dev/null || return 1; done
  remaining=$(docker_cmd ps -aq --no-trunc --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.service=app') || return 1
  [[ -z $remaining ]]
}
rollback() {
  local projects old_app state observed
  if "$prepared"; then metadata swap "$update_id" previous || return 1; fi
  if [[ $postgres_changed == true ]]; then
    old_compose up -d --no-deps --no-build --pull never --wait --wait-timeout 120 postgres || return 1
  fi
  # Check schema and grants again after any postgres recreation, BEFORE an app starts.
  no_active_writers || return 1
  observed=$(snapshot) || return 1
  state=$(printf '%s' "$observed" | metadata classify "$update_id") || return 1
  [[ $state == ROLLBACK ]] || return 1
  projects=$(printf '%s' "$observed" | metadata continuity "$update_id") || return 1
  old_compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 app || return 1
  old_app=$(old_compose ps -q app) || return 1
  hook rollback-probe || return 1
  probe_app "$old_app" "$source_revision" "$source_count" "$source_label" "$projects" || return 1
}
finish() {
  local code=${1:-$?} state='STOPPED_UNKNOWN_STATE' current=''
  trap - EXIT INT TERM
  if (( code == 0 )); then return; fi
  set +e
  if "$rollback_requested";then
    metadata rollback-requested "$update_id" || { printf 'Cannot record rollback request; no rollback attempted.\n' >&2;exit 1; }
    printf 'Operator requested rollback. Record: %s/update.json\n' "$update_dir"
  else
    metadata failure "$update_id" "$phase" "$code"
    printf 'UPDATE FAILED at step %s. Record: %s/update.json\n' "$phase" "$update_dir" >&2
  fi
  if "$copy_created"; then docker_cmd rm "${project}-update-copy" >/dev/null 2>&1; fi
  if "$accepted" || [[ $(metadata accepted "$update_id") == true ]]; then
    remove_probe
    printf 'ROLL_FORWARD_ONLY: ACCEPTED is recorded; users may have written. Keep the target app and recover forward.\n' >&2
    exit "$code"
  fi
  probe_removed=true; remove_probe || probe_removed=false
  apps_removed=true; remove_app_containers || apps_removed=false
  if [[ $probe_removed != true || $apps_removed != true ]]; then
    metadata outcome "$update_id" STOPPED_UNKNOWN_STATE
    printf 'STOPPED_UNKNOWN_STATE: probe or app container could not be removed.\n' >&2
    exit "$code"
  fi
  # A disconnected tool client can leave a provisioner running. A snapshot is
  # admissible only after all one-offs terminate and are removed, with PG alone.
  if [[ ${SCOPESIGMA_UPDATE_TEST_FAIL_AT:-} != lost-commit ]] && no_active_writers; then
    current=$(snapshot)
  fi
  state=$(printf '%s' "$current" | metadata classify "$update_id")
  if [[ $state == REPAIR_PREVIOUS_GRANTS ]]; then
    old_compose run --rm --no-deps --pull never -T migrate
    current=''
    if no_active_writers; then current=$(snapshot); fi
    state=$(printf '%s' "$current" | metadata classify "$update_id")
    [[ $state == ROLLBACK || $state == STOPPED_UNKNOWN_STATE ]] || state=STOPPED_NEEDS_DECISION
  fi
  if [[ $state == ROLLBACK ]]; then
    if rollback; then state=ROLLED_BACK
    else
      remove_app_containers
      current=''
      if no_active_writers; then current=$(snapshot); fi
      state=$(printf '%s' "$current" | metadata classify "$update_id")
      [[ $state == STOPPED_UNKNOWN_STATE ]] || state=STOPPED_NEEDS_DECISION
    fi
  fi
  case "$state" in ROLLED_BACK|STOPPED_NEEDS_DECISION|STOPPED_UNKNOWN_STATE) ;; *) state=STOPPED_UNKNOWN_STATE ;; esac
  if [[ $state == STOPPED_* ]]; then
    remove_app_containers || printf 'Could not prove app-container removal; keep the installation offline.\n' >&2
  fi
  pg_container=$(compose ps -q postgres)
  if [[ -n $pg_container ]]; then
    postgres_after=$(docker_cmd inspect --format '{{.State.StartedAt}}' "$pg_container")
    if [[ -n $postgres_after ]]; then
      printf '{"before":"%s","after":"%s"}' "$postgres_before" "$postgres_after" | store postgresStartedAt
    fi
  fi
  metadata outcome "$update_id" "$state"
  printf '%s. Backup (when verified): %s/backup/. No database was restored.\n' "$state" "$update_dir" >&2
  if "$rollback_requested" && [[ $state == ROLLED_BACK ]]; then exit 0;fi
  exit "$code"
}
verify_previous_images() {
  local image expected actual
  while read -r image expected; do
    actual=$(docker_cmd image inspect --format '{{.Id}}' "$image") || return 1
    [[ -z $expected || $actual == "$expected" ]] || fail "Previous image identity mismatch: $image"
  done < <(metadata previous-images "$update_id")
}
admin_query() { compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U scopesigma_owner -d postgres -Atq; }
database_catalog() {
  printf "select coalesce(json_agg(json_build_object('name',datname,'oid',oid::text,'allowConnections',datallowconn) order by datname),'[]') from pg_database;\n" | admin_query
}
restore_fields() {
  metadata restore-last "$update_id" | docker_cmd run --rm --pull never -i --network none --entrypoint node "$runtime_image" -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>{const a=JSON.parse(b);console.log([a.attempt,a.targetDatabase,a.failedDatabase,a.sourceOid??"",a.targetOid??""].join("\n"))})'
}
restore_failure() {
  local code=$?
  trap - EXIT INT TERM
  if (( code != 0 )); then
    remove_app_containers || true
    printf 'Restore interrupted or failed. All databases are retained. Run status; resume uses recorded database identities and renames.\n' >&2
  fi
  exit "$code"
}
resume_restore() {
  trap restore_failure EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  [[ $accepted == false ]] || fail 'ACCEPTED: restore refused; roll forward only.'
  if [[ $(metadata restore-restored "$update_id") == true ]]; then
    metadata outcome "$update_id" RESTORED
    trap - EXIT INT TERM
    return
  fi
  remove_app_containers || fail 'Cannot remove application containers.'
  no_active_writers || fail 'STOPPED_UNKNOWN_STATE: a writer tool may still be running.'
  metadata backup-verify "$update_id"
  # Also finds a durable PASS receipt after a kill between db:restore and journalling.
  metadata restore-receipt "$update_id"
  mapfile -t restore_info < <(restore_fields)
  [[ ${#restore_info[@]} == 5 ]] || fail 'Cannot read restore attempt.'
  restore_target=${restore_info[1]} failed_database=${restore_info[2]}
  if [[ -z ${restore_info[3]} ]]; then
    database_catalog | metadata restore-identities "$update_id"
  fi
  action=$(database_catalog | metadata restore-action "$update_id")
  if [[ $action == preserve ]]; then
    # Identifiers are allocated/validated by the checksummed helper. This uses
    # the local postgres socket, never a password or connection URL in host argv.
    printf 'alter database scopesigma allow_connections false;\nselect pg_terminate_backend(pid) from pg_stat_activity where datname=\x27scopesigma\x27;\nalter database scopesigma rename to "%s";\n' "$failed_database" | admin_query
    interrupt_hook restore-preserved
    metadata restore-mark "$update_id" preserved
    action=$(database_catalog | metadata restore-action "$update_id")
  fi
  if [[ $action == promote ]]; then
    # Reconcile a rename whose response or subsequent journal write was lost.
    metadata restore-mark "$update_id" preserved
    printf 'alter database "%s" allow_connections false;\nselect pg_terminate_backend(pid) from pg_stat_activity where datname=\x27%s\x27;\nalter database "%s" rename to scopesigma;\n' "$restore_target" "$restore_target" "$restore_target" | admin_query
    interrupt_hook restore-promoted
    metadata restore-mark "$update_id" promoted
    action=$(database_catalog | metadata restore-action "$update_id")
  fi
  [[ $action == finish ]] || fail 'Ambiguous restore database state.'
  metadata restore-mark "$update_id" preserved
  metadata restore-mark "$update_id" promoted
  printf 'alter database scopesigma allow_connections true;\n' | admin_query
  if "$prepared";then metadata swap "$update_id" previous;fi
  if [[ $postgres_changed == true ]]; then
    old_compose up -d --no-deps --no-build --pull never --wait --wait-timeout 120 postgres
  fi
  no_active_writers || fail 'Cannot prove restore tool termination.'
  old_compose run --rm --no-deps --pull never -T migrate
  no_active_writers || fail 'Previous restore provisioner termination could not be proved.'
  metadata restore-defaults-sql "$update_id" | psql_query
  projects=$(snapshot | metadata restore-check "$update_id")
  old_compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 app
  old_app=$(old_compose ps -q app)
  probe_app "$old_app" "$source_revision" "$source_count" "$source_label" "$projects"
  metadata restore-mark "$update_id" RESTORED
  metadata outcome "$update_id" RESTORED
  trap - EXIT INT TERM
  printf 'RESTORED. Preserved failed database: %s. No database was dropped.\n' "$failed_database"
}
# Receives one backup file on stdin as the operations user: $1 name, $2 expected SHA-256.
rehydrate_receiver='f="/backups/$1"; if [ -e "$f" ] || [ -L "$f" ]; then test -f "$f" && test ! -L "$f" && cmp -s - "$f" || exit 1; else umask 077; rm -f "$f.part" || exit 1; if cat > "$f.part" && h=$(sha256sum < "$f.part") && [ "${h%% *}" = "$2" ]; then mv "$f.part" "$f" || { rm -f "$f.part"; exit 1; }; else rm -f "$f.part"; echo "Backup stream incomplete or changed: $1" >&2; exit 1; fi; fi; chmod 600 "$f"'
confirmed_restore() {
  [[ $accepted == false ]] || fail 'ACCEPTED: restore refused; roll forward only.'
  printf '%s' "$current" | docker_cmd run --rm --pull never -i --network none --entrypoint node "$runtime_image" -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>console.log(JSON.stringify({database:JSON.parse(b)})))' | metadata restore-admit "$update_id"
  metadata backup-verify "$update_id"
  printf 'Restore the verified pre-update backup above. This discards failed migration changes. No accepted writes may be discarded.\n'
  read -r -p "Type the Compose project name ($project) to confirm data restore: " answer || fail 'Typed project confirmation is required.'
  [[ $answer == "$project" ]] || fail 'Project name did not match; restore cancelled.'
  [[ $(metadata restore-cutover "$update_id") == false ]] || fail 'Verified restore cutover is pending; use resume.'
  # A previous STARTED attempt without a PASS receipt is never reused.
  if [[ $(metadata restore-pending "$update_id") == true ]]; then metadata restore-mark "$update_id" FAILED;fi
  database_catalog | metadata restore-attempt "$update_id" >/dev/null
  mapfile -t restore_info < <(restore_fields)
  restore_number=${restore_info[0]} restore_target=${restore_info[1]}
  backup_name=$(metadata restore-copy "$update_id")
  restore_copy="$update_dir/restore/$restore_number"
  trap restore_failure EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  # Rehydrate a missing volume pair, refusing to replace different bytes. Restore
  # itself reads the checked attempt copy so no volume race changes its input.
  # The operator's shell reads its private mode-700 copy and streams each file to the
  # operations user, which owns the backups volume. Root under cap_drop ALL could not
  # read the copy or chown (D-220); this needs no root and no added capability.
  # A cut stream publishes nothing: the receiver renames the .part file only after its
  # SHA-256 matches the operator copy, so a retry starts clean.
  for file in "$backup_name" "$backup_name.json"; do
    expected_sha=$(sha256sum < "$restore_copy/$file"); expected_sha=${expected_sha%% *}
    old_compose --profile tools run --rm --no-deps --pull never -T operations sh -c "$rehydrate_receiver" sh "$file" "$expected_sha" < "$restore_copy/$file"
  done
  no_active_writers || fail 'Cannot prove backup-copy tool termination.'
  # Mount the verified host pair directly; this works even if its volume copy was
  # removed. The tool's receipt goes beside this attempt's copy, never the source.
  old_compose --profile tools run --rm --no-deps --pull never -T --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$restore_copy:/verified-copy" operations sh -c \
    'DATABASE_ADMIN_URL="${DATABASE_URL%/*}/postgres" exec pnpm db:restore -- "/verified-copy/$1" --database "$2"' sh "$backup_name" "$restore_target"
  interrupt_hook restore-created
  no_active_writers || fail 'Cannot prove restore tool termination.'
  metadata restore-receipt "$update_id"
  interrupt_hook restore-passed
  resume_restore
}
# Status never loads images, creates a lock, reconciles files or writes a record.
if [[ $command == status ]]; then
  metadata_readonly=,readonly
  current=null databases='[]' writers=true
  pg_container=$(compose ps -q postgres) || pg_container=''
  app_container=$(compose ps -q app) || app_container=''
  pg_image_id=''
  if [[ -n $pg_container && $(docker_cmd inspect --format '{{.State.Running}}' "$pg_container") == true ]];then
    current=$(snapshot 2>/dev/null) || current=null
    databases=$(printf "select coalesce(json_agg(datname order by datname),'[]') from pg_database where datname='scopesigma' or datname like 'scopesigma_restore_%%' or datname like 'scopesigma_failed_%%';\n" | compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U scopesigma_owner -d postgres -Atq 2>/dev/null) || databases='[]'
    pg_image_id=$(docker_cmd inspect --format '{{.Image}}' "$pg_container") || pg_image_id=''
  fi
  ids=$(oneoff_ids) || ids=unknown
  active=$(docker_cmd ps -q --no-trunc --filter "label=com.docker.compose.project=$project") || active=unknown
  if [[ -z $ids && -n $pg_container ]]; then
    writers=false
    for container in $active; do [[ $container == "$pg_container" || $container == "$app_container" ]] || writers=true; done
  fi
  printf '{"database":%s,"databases":%s,"writers":%s,"postgresImageId":"%s"}' "$current" "$databases" "$writers" "$pg_image_id" | metadata status
  exit 0
fi
if [[ $command == update ]]; then
metadata incomplete-check
plan=$(metadata identity "$project") || fail 'Installation identity or version check failed.'
pg_container=$(compose ps -q postgres); app_container=$(compose ps -q app)
[[ -n $pg_container && $pg_container != *$'\n'* && -n $app_container && $app_container != *$'\n'* ]] || fail 'unhealthy stack: exactly one postgres and app required.'
[[ $(docker_cmd inspect --format '{{.State.Running}}' "$pg_container") == true && $(docker_cmd inspect --format '{{.State.Health.Status}}' "$app_container") == healthy ]] || fail 'unhealthy stack: postgres must run and app must be healthy.'
mapfile -t running < <(docker_cmd ps -q --no-trunc --filter "label=com.docker.compose.project=$project")
[[ ${#running[@]} == 2 && " ${running[*]} " == *" $pg_container "* && " ${running[*]} " == *" $app_container "* ]] || fail 'unhealthy stack: other project containers are running.'
config_hash=$(compose config --hash postgres | awk '$1=="postgres" {print $2}')
[[ -n $config_hash && $config_hash == "$(docker_cmd inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$pg_container")" ]] || fail 'PostgreSQL configuration hash mismatch (D-116).'
pg_image=$(compose config --images postgres)
[[ -n $pg_image && $(docker_cmd image inspect --format '{{.Id}}' "$pg_image") == "$(docker_cmd inspect --format '{{.Image}}' "$pg_container")" ]] || fail 'PostgreSQL image ID mismatch (D-116).'
postgres_before=$(docker_cmd inspect --format '{{.State.StartedAt}}' "$pg_container")
# The loaded image is checked, never connected to the database or its volume.
target_pg=${manifest_fields[8]%% *}
pg_version=$(docker_cmd run --rm --pull never --network none --entrypoint postgres "$target_pg" --version)
[[ $pg_version =~ PostgreSQL\)\ ([0-9]+)\. ]] || fail 'Cannot determine target PostgreSQL major.'
target_major=${BASH_REMATCH[1]}
source_major=$(compose exec -T postgres sh -c 'cat "$PGDATA/PG_VERSION"')
[[ $source_major == "$target_major" ]] || fail 'PostgreSQL major change is unsupported; use a separately planned major upgrade.'
db_before=$(snapshot) || fail 'Cannot read current database state.'
about=$(docker_cmd exec -i "$app_container" node --input-type=module - about < "$bundle/update-support.mjs") || fail 'Current health/About probe failed.'
plan=$(printf '{"plan":%s,"database":%s,"about":%s}' "$plan" "$db_before" "$about" | metadata admit) || fail 'Current identity or migration-prefix mismatch.'
check_space() {
  local available
  available=$(df -Pk -- "$1" | awk 'NR==2 {print $4}') || fail 'Cannot check disk space.'
  [[ $available =~ ^[0-9]+$ ]] && (( available >= $2 )) || fail "At least 12 GiB plus $3 free disk space is required on $1."
}
database_bytes=$(printf 'select pg_database_size(current_database());\n' | psql_query)
[[ $database_bytes =~ ^[0-9]+$ ]] || fail 'Cannot read database size.'
check_space "$install_dir" "$((12*1024*1024+(3*database_bytes+1023)/1024))" 'three times the database size'
docker_root=$(docker_cmd info --format '{{.DockerRootDir}}')
[[ -n $docker_root ]] || fail 'Cannot read Docker data directory.'
if [[ $docker_desktop_wsl == true ]]; then
  # The distro's own directory of that name is not Docker Desktop's virtual disk (D-220).
  printf "Warning: Free space on Docker Desktop's virtual disk cannot be checked from WSL. Confirm at least 12 GiB plus the images.tar size is free (Docker Desktop Settings → Resources, or \`docker system df\`) before typing yes.\n" >&2
elif [[ -d $docker_root ]]; then
  image_bytes=$(stat -c %s "$bundle/images.tar")
  check_space "$docker_root" "$((12*1024*1024+(image_bytes+1023)/1024))" 'images.tar size'
else
  printf 'Warning: Skipping Docker free disk space check: %s is not visible. Ensure 12 GiB plus images.tar size is free there.\n' "$docker_root" >&2
fi
# Read-only readiness test with the old operations image, credentials expanded only inside.
compose --profile tools run --rm --no-deps --pull never -T operations sh -c \
  'test -n "$DATABASE_URL" && (test -f /app/release-tools/db-restore.js || test -f /app/scripts/ops/db-restore.ts) && command -v pg_restore >/dev/null && DATABASE_ADMIN_URL="${DATABASE_URL%/*}/postgres" node -e '\''const p=require("./package.json");if(!p.scripts["db:restore"])process.exit(1);const {Client}=require("pg");const c=new Client({connectionString:process.env.DATABASE_ADMIN_URL,connectionTimeoutMillis:10000});c.connect().then(()=>c.query("select 1")).then(()=>c.end()).catch(()=>{console.error("Restore admin connection failed");process.exit(1)})'\''' \
  >/dev/null || fail 'Previous operations image is not ready for confirmed restore.'
printf '%s' "$plan" | metadata print-plan
if ! "$yes"; then
  [[ -t 0 ]] || fail 'Non-interactive updates require --yes.'
  read -r -p 'Proceed with this update and downtime? [yes/no] ' answer
  [[ $answer == yes ]] || fail 'Update cancelled; running containers unchanged.'
fi
fields=$(printf '%s' "$plan" | metadata plan-fields)
mapfile -t fields <<< "$fields"
source_revision=${fields[0]} source_count=${fields[1]} source_label=${fields[2]} source_operations=${fields[3]} postgres_changed=${fields[4]}
target_revision=${fields[5]} target_count=${fields[6]} target_label=${fields[7]}
# Rollback reverse-recreates PostgreSQL only for a changed image; the injected
# failing healthcheck would otherwise survive a ROLLED_BACK outcome.
[[ ${SCOPESIGMA_UPDATE_TEST_FAIL_AT:-} != postgres || $postgres_changed == true ]] || fail 'The postgres failure hook requires a changed PostgreSQL image.'
update_id=$(date -u +u%Y%m%dt%H%M%Sz)
update_dir="$install_dir/updates/$update_id"
printf '%s' "$plan" | metadata init "$update_id" "$postgres_before" "$allow_test"
else
  update_id=$(metadata select "$recovery_id")
  update_dir="$install_dir/updates/$update_id"
  metadata resume-admit "$update_id" >/dev/null
  verify_previous_images
  mapfile -t fields < <(metadata recovery-fields "$update_id")
  [[ ${#fields[@]} == 11 ]] || fail 'Cannot read recovery fields.'
  source_revision=${fields[0]} source_count=${fields[1]} source_label=${fields[2]} source_operations=${fields[3]} postgres_changed=${fields[4]}
  target_revision=${fields[5]} target_count=${fields[6]} target_label=${fields[7]} postgres_before=${fields[8]} prepared=${fields[9]} accepted=${fields[10]}
  if [[ $command == restore ]]; then [[ $accepted == false ]] || fail 'ACCEPTED: restore refused; roll forward only.';fi
  if "$rollback_requested"; then [[ $accepted == false ]] || fail 'ACCEPTED: rollback refused; roll forward only.'; fi
  # Reconcile a leftover unpublished probe before observing the database.
  if docker_cmd inspect "${project}-update-probe" >/dev/null 2>&1; then
    probe_started=true;remove_probe || fail 'Cannot reconcile leftover probe.'
  fi
  if [[ $(metadata restore-pending "$update_id") == true && $command == resume ]]; then
    [[ $rollback_requested == false ]] || fail 'Restore cutover is pending; resume it before any further decision.'
    resume_restore;exit 0
  fi
  if [[ $accepted == false ]]; then
    remove_app_containers || fail 'Cannot remove application containers.'
    no_active_writers || fail 'STOPPED_UNKNOWN_STATE: a writer tool may still be running.'
    current=$(snapshot) || fail 'STOPPED_UNKNOWN_STATE: cannot read database.'
    state=$(printf '%s' "$current" | metadata classify "$update_id")
    [[ $state != STOPPED_UNKNOWN_STATE ]] || fail 'STOPPED_UNKNOWN_STATE: database is not a known source or target.'
  fi
  if [[ $command == resume && $rollback_requested == false && $accepted == false ]];then
    pg_container=$(compose ps -q postgres)
    pg_image_id=$(docker_cmd inspect --format '{{.Image}}' "$pg_container")
    printf '{"postgresImageId":"%s"}' "$pg_image_id" | metadata resume-reconcile "$update_id"
  fi
  if [[ $command == restore ]]; then confirmed_restore;exit 0;fi
  if "$rollback_requested"; then
    phase=rollback
    finish 1
  fi
fi
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if ! completed 1; then
step 1 started
compose stop app
# Stop must fully quiesce both write-capable client roles; a lingering external
# session prevents the snapshot rather than allowing a racy backup boundary.
quiescent=false
for attempt in {1..30}; do
  clients=$(printf "select count(*) from pg_stat_activity where usename in ('scopesigma_app','scopesigma_purge');\n" | psql_query)
  if [[ $clients == 0 ]]; then quiescent=true; break; fi
  sleep 1
done
"$quiescent" || fail 'Application/purge connections did not drain.'
# A stopped old container must not survive a later committed/unknown outcome:
# `compose start` would otherwise revive its incompatible image and environment.
compose rm -f -s app
snapshot | store quiescentSnapshot
step 1 completed
fi
if ! completed 2; then
step 2 started
hook backup
backup_output=$(compose --profile tools run --rm --no-deps --pull never -T operations pnpm db:backup)
backup_name=$(printf '%s' "$backup_output" | metadata backup-name)
unset backup_output
metadata backup-reset "$update_id"
docker_cmd create --name "${project}-update-copy" --label "com.docker.compose.project=$project" --label com.docker.compose.oneoff=True --network none \
  --mount "type=volume,src=${project}_backups,dst=/backups,readonly" --entrypoint sh "$source_operations" -c true >/dev/null
copy_created=true
for name in "$backup_name" "$backup_name.json"; do
  copy="$update_dir/backup/$name"
  docker_cmd cp "${project}-update-copy:/backups/$name" "$copy"
  [[ -f $copy && ! -L $copy ]] || fail "Backup copy must be a regular file: $name"
  chmod 600 "$copy"
done
docker_cmd rm "${project}-update-copy" >/dev/null
copy_created=false
no_active_writers || fail 'Backup/copy tool termination could not be proved.'
metadata backup-verify "$update_id"
step 2 completed
fi
if ! completed 3; then
step 3 started
metadata prepare "$update_id"
prepared=true
step 3 completed
fi
if ! completed 4; then
step 4 started
if [[ ${SCOPESIGMA_UPDATE_TEST_KILL_AT:-} == step-4-first-file ]];then
  metadata swap "$update_id" target first-file
  interrupt_hook step-4-first-file
fi
metadata swap "$update_id" target
step 4 completed
fi
if ! completed 5; then
step 5 started
if [[ ${SCOPESIGMA_UPDATE_TEST_FAIL_AT:-} == postgres ]]; then
  # Admission above restricts this override to an explicitly allowed test bundle.
  # Recreate the target with a failing healthcheck so up --wait itself fails.
  # The previous Compose file does not include this override, so rollback removes
  # the injected healthcheck when it reverse-recreates PostgreSQL.
  cat > "$update_dir/postgres-readiness-test.yaml" <<'POSTGRES_TEST'
services:
  postgres:
    healthcheck:
      test: [CMD-SHELL, "exit 1"]
      interval: 1s
      timeout: 1s
      retries: 1
      start_period: 5s
POSTGRES_TEST
  compose -f "$update_dir/postgres-readiness-test.yaml" up -d --no-deps --no-build --pull never --wait --wait-timeout 30 postgres
  fail 'Test PostgreSQL unexpectedly became ready.'
elif [[ $postgres_changed == true ]]; then
  compose up -d --no-deps --no-build --pull never --wait --wait-timeout 120 postgres
fi
pg_container=$(compose ps -q postgres)
postgres_after=$(docker_cmd inspect --format '{{.State.StartedAt}}' "$pg_container")
printf '{"before":"%s","after":"%s"}' "$postgres_before" "$postgres_after" | store postgresStartedAt
step 5 completed
fi
if ! completed 6; then
step 6 started
# Only admitted test bundles can reach these hooks. They reproduce committed
# revokes (including a column-only change), not a guessed step-based state.
if [[ ${SCOPESIGMA_UPDATE_TEST_FAIL_AT:-} == provision ]]; then
  printf 'revoke select on public.projects from scopesigma_app;\n' | psql_query
  hook provision
elif [[ ${SCOPESIGMA_UPDATE_TEST_FAIL_AT:-} == column-grant ]]; then
  printf 'revoke update (hidden) on public.projects from scopesigma_app;\n' | psql_query
  hook column-grant

fi
compose run --rm --no-deps --pull never -T migrate
no_active_writers || fail 'Migration tool termination could not be proved.'
hook lost-commit
hook after-migration
snapshot | store databaseAfter
# Verify exact target hashes and the target's restricted application/purge roles.
snapshot | metadata target-check "$update_id"
compose --profile tools run --rm --no-deps --pull never -T operations pnpm db:verify-roles
no_active_writers || fail 'Role-verification tool termination could not be proved.'
step 6 completed
fi
if ! completed 7; then
step 7 started
probe_started=true
compose run -d --no-deps --pull never --name "${project}-update-probe" app >/dev/null
[[ $(docker_cmd inspect --format '{{json .HostConfig.PortBindings}}' "${project}-update-probe") == '{}' || $(docker_cmd inspect --format '{{json .HostConfig.PortBindings}}' "${project}-update-probe") == null ]] || fail 'Probe container unexpectedly publishes ports.'
# Wait for readiness inside the unpublished container; no host port is opened.
ready=false
# shellcheck disable=SC2034 # Bounded wait; only the number of iterations matters.
for attempt in {1..60}; do
  if docker_cmd exec -i "${project}-update-probe" node --input-type=module - about < "$bundle/update-support.mjs" >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
"$ready" || fail 'Unpublished probe container did not become ready.'
hook probe
hook rollback-probe
projects=$(snapshot | metadata continuity "$update_id")
probe_app "${project}-update-probe" "$target_revision" "$target_count" "$target_label" "$projects"
printf '[{"container":"unpublished","health":"PASS","about":"PASS","projects":"PASS","wrongHost":"PASS","dataContinuity":"PASS"}]' | store probes
remove_probe
no_active_writers || fail 'Probe/tool termination could not be proved.'
step 7 completed
fi
if ! completed 8; then
step 8 started
printf true | store ACCEPTED
accepted=true
hook after-acceptance
compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 app
app_container=$(compose ps -q app)
# After acceptance only health/About are required: project writes may now occur.
probe_app "$app_container" "$target_revision" "$target_count" "$target_label"
step 8 completed
fi
if ! completed 9; then
step 9 started
metadata outcome "$update_id" SUCCESS
step 9 completed
fi
printf '\nBackup copy: %s/backup/\nCopy the dump and matching metadata to protected storage on another device.\n' "$update_dir"
if ! docker_cmd image ls --format '{{.Repository}}:{{.Tag}}' | metadata image-cleanup "$update_id"; then
  printf 'Could not list older release image sets. Inspect them manually; keep current and previous sets.\n' >&2
fi
printf 'No image or backup was removed.\n'
