# shellcheck shell=bash
# Shared library for the recorded Dell deploy scripts (#201, D-080). Source from Bash only.
#
# Shell rules for every script in this directory (the 2026-11-15 9ea96c35 rollback was caused by breaking them):
# - Scripts run under `set -eE -o pipefail`. With -E, an ERR trap is inherited by $(...), <(...) and pipeline
#   subshells. The rollback handler therefore acts only in the top-level shell ($BASHPID == $$); in a subshell it
#   just exits with the failing status, and the failing command in the main shell fires the trap there, once.
# - A command whose non-zero exit is expected (diff, cmp, grep -q, grep with no match) never runs unguarded inside
#   $(...) or a pipeline. Run it top-level with its status captured (`status_of`), or write output to a file first.
# - No `producer | grep -q`: under pipefail grep -q may exit early and the producer's SIGPIPE fails the pipeline.
#   Use `output_contains` (captures to a file, then greps it with explicit status handling).
# - A `! cmd` or `cmd || ...` is exempt from set -e: use explicit `if ...; then die ...; fi` for guards.

DEPLOY_PRODUCTION_IMAGE_PREFIX=scopesigma-site
DEPLOY_IMAGE_PREFIX=$DEPLOY_PRODUCTION_IMAGE_PREFIX
DEPLOY_SITE_KEYS=(SITE_SERVED_CHECKOUT SITE_HOST SITE_APP_URL SITE_SHIP_LOCK SITE_COMPOSE_OVERRIDE SITE_USB_MOUNT
  SITE_USB_LABEL SITE_USB_FSTYPE SITE_USB_DIR SITE_USB_LABEL_DIR SITE_POSTGRES_IMAGE_ID SITE_TRUSTED_PROXIES_RE
  SITE_F14_COUNT_LIMIT SITE_F14_APPROVED_FILE SITE_RETENTION_OUT SITE_SIGN_IN_STATE_FILE SITE_SIGN_IN_REHEARSAL
  SITE_KIND SITE_IMAGE_PREFIX SITE_PROXY_PORT)

# Time limits for the live switch, rollback, and gate check while the ship lock is held.
DEPLOY_WAIT_TIMEOUT=300
DEPLOY_CURL_MAX_TIME=30
DEPLOY_GATE_CHECK_TIMEOUT=30

take_ship_lock() {
  local timeout=$1 inherit=${2:-0}
  # --lock-held passes the ship lock on fd 9. Check both the file and the lock.
  if [[ $inherit == 1 && "$SITE_SHIP_LOCK" -ef /proc/$$/fd/9 ]] && flock -n 9; then
    return 0
  fi
  exec 9>> "$SITE_SHIP_LOCK" || die 'could not open the ship lock'
  flock -w "$timeout" 9 || die "ship lock not acquired within $timeout s"
}

refuse_compose_overrides() {
  local key
  while IFS= read -r key; do
    case $key in
      SCOPESIGMA_DEPLOY_SITE_FILE) ;;
      # The two port aliases are reserved for pre-cutover Compose settings.
      SCOPEDELTA_PORT|SCOPEDDELTA_PORT|\
      COMPOSE_*|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_CONFIG|SCOPESIGMA_*|PILOT_PORT|POSTGRES_*|APP_DB_*|PURGE_DB_*|PG[A-Z]*|DATABASE_URL|DATABASE_*|*_DATABASE_URL|SOURCE_*|QUALITY_DEPENDENCIES|STAFFING_EVIDENCE_DIR|VERIFICATION_MILESTONE)
        die "Unset exported override $key; recorded deploys use the served checkout's .env." ;;
    esac
  done < <(compgen -e)
}

require_owned_path() {
  local kind=$1 file=$2 mode logical physical
  case /$file/ in
    */./*|*/../*) die "unsafe deployment $kind: $file contains a dot path component" ;;
  esac
  while [[ $file != / && $file == */ ]]; do file=${file%/}; done
  if [[ -L $file || ! -O $file ]] ||
      { [[ $kind == directory ]] && [[ ! -d $file ]]; } ||
      { [[ $kind == file ]] && [[ ! -f $file ]]; }; then
    die "unsafe deployment $kind: $file must be operator-owned and must not be a symlink"
  fi
  logical=$(realpath -es -- "$file") || die "cannot resolve $file"
  physical=$(realpath -e -- "$file") || die "cannot resolve $file"
  [[ $logical == "$physical" ]] || die "unsafe deployment $kind: $file must not traverse a symlink"
  mode=$(stat -c %a -- "$file") || die "cannot read permissions of $file"
  (( (8#$mode & 022) == 0 )) || die "unsafe deployment $kind: $file is writable by group or others"
}

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }
# usage: a flag that needs a value has none (`[[ $# -ge 2 ]] || usage`, as in gate.sh). Each script sets USAGE.
usage() { printf 'Usage: %s\n' "${USAGE:-see the script header}" >&2; exit 2; }
# die: stop. Once the rollback trap is installed (Phase B), stop through the rollback handler, so an explicit guard
# failure rolls back exactly like a failing command (an `exit` alone would bypass the ERR trap).
die() {
  printf 'STOP: %s\n' "$*" >&2
  if [[ ${DEPLOY_TRAP_ACTIVE:-0} == 1 ]]; then rollback_on_error 1; fi
  exit 1
}

# status_of VAR cmd...: run cmd top-level, store its exit status in VAR, never trip set -e or the ERR trap.
status_of() {
  local __var=$1 __rc=0; shift
  "$@" || __rc=$?
  printf -v "$__var" '%s' "$__rc"
}

# output_contains PATTERN FILE cmd...: run cmd with stdout+stderr to FILE, then grep -q -e PATTERN FILE.
# Returns 0 (match), 1 (no match) or 2 (cmd failed or grep error). Call it as `status_of RC output_contains ...`
# and test RC top-level, so a failure reaches set -e and the ERR trap.
output_contains() {
  local pattern=$1 file=$2 rc=0; shift 2
  "$@" > "$file" 2>&1 || return 2
  grep -q -e "$pattern" -- "$file" || rc=$?
  (( rc <= 1 )) || return 2
  return "$rc"
}

# load_site FILE: parse KEY=VALUE lines (no shell evaluation; the file is data, never sourced).
load_site() {
  local file=$1 line key value
  refuse_compose_overrides
  unset DEPLOY_COMPOSE_DIR DEPLOY_COMPOSE_SNAPSHOT DEPLOY_COMPOSE_SHA256 DEPLOY_COMPOSE_PROJECT
  [[ $file == /* ]] || file=$PWD/$file
  [[ -f $file && ! -L $file ]] || die "site file missing or a symlink: $file (copy scripts/ops/deploy/site.example.env)"
  for key in "${DEPLOY_SITE_KEYS[@]}"; do printf -v "$key" '%s' ''; done
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    [[ $line =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]] || die 'site file: malformed assignment'
    key=${BASH_REMATCH[1]}; value=${BASH_REMATCH[2]}
    [[ " ${DEPLOY_SITE_KEYS[*]} " == *" $key "* ]] || die "site file: unknown key $key"
    if [[ $value =~ ^\'(.*)\'$ ]]; then value=${BASH_REMATCH[1]}; fi
    printf -v "$key" '%s' "$value"
  done < "$file"
  for key in SITE_SERVED_CHECKOUT SITE_HOST SITE_APP_URL SITE_SHIP_LOCK SITE_USB_MOUNT; do
    [[ -n ${!key} ]] || die "site file: $key is required"
  done
  [[ $SITE_SERVED_CHECKOUT == /* ]] || die 'site file: SITE_SERVED_CHECKOUT must be absolute'
  [[ $SITE_HOST =~ ^[A-Za-z0-9.-]+$ ]] || die 'site file: SITE_HOST must be a host name'
  [[ $SITE_APP_URL =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || die 'site file: SITE_APP_URL must be http://127.0.0.1:<port>'
  : "${SITE_USB_LABEL_DIR:=/dev/disk/by-label}" "${SITE_F14_COUNT_LIMIT:=50}" "${SITE_USB_FSTYPE:=exfat}"
  : "${SITE_SIGN_IN_STATE_FILE:=$HOME/.config/scopesigma/sign-in-state.json}"
  [[ $SITE_SIGN_IN_STATE_FILE == /* ]] || die 'site file: SITE_SIGN_IN_STATE_FILE must be absolute'
  [[ -z $SITE_SIGN_IN_REHEARSAL || $SITE_SIGN_IN_REHEARSAL == true ]] || die 'site file: SITE_SIGN_IN_REHEARSAL must be empty or true'
  site_mode_guard data "$file"
  if [[ -n ${SCOPESIGMA_DEPLOY_SITE_FILE:-} ]]; then export SCOPESIGMA_DEPLOY_SITE_FILE=$file; fi
  DEPLOY_DIRECT_CURL_ARGS=()
  if [[ $SITE_KIND == disposable ]]; then DEPLOY_DIRECT_CURL_ARGS=(--noproxy '*'); fi
  export SITE_HOST SITE_APP_URL SITE_SIGN_IN_REHEARSAL DEPLOY_PROXY_PORT
}

site_file() { printf '%s\n' "${SCOPESIGMA_DEPLOY_SITE_FILE:-$HOME/.config/scopesigma/deploy-site.env}"; }

# Check the two mode signals before Docker, then check the running PostgreSQL
# project where required. Build and retention can run without a database.
site_mode_guard() {
  local phase=$1 marker=$SITE_SERVED_CHECKOUT/.scopesigma-disposable-site
  local project cid
  if [[ $phase == data ]]; then
    DEPLOY_IMAGE_PREFIX=$DEPLOY_PRODUCTION_IMAGE_PREFIX DEPLOY_PROXY_PORT=443
    DEPLOY_MIGRATE_REPO=$DEPLOY_IMAGE_PREFIX-main-migrate
    case $SITE_KIND in
      '')
        if [[ -n $SITE_IMAGE_PREFIX || -n $SITE_PROXY_PORT || $SITE_SIGN_IN_REHEARSAL == true || -e $marker || -L $marker ]]; then
          die 'production site refuses disposable settings or a disposable marker'
        fi
        require_served_marker "$SITE_SERVED_CHECKOUT"
        return 0 ;;
      disposable) ;;
      *) die 'site file: unknown SITE_KIND' ;;
    esac
    [[ $SITE_IMAGE_PREFIX =~ ^scopesigma-dev-[a-z0-9][a-z0-9_-]*$ ]] \
      || die 'disposable site: SITE_IMAGE_PREFIX must be a non-reserved scopesigma-dev- project name'
    [[ -f $marker && ! -L $marker ]] || die 'disposable site: missing or invalid disposable marker'
    for marker in .scopesigma-served-checkout .scopedelta-served-checkout; do
      [[ ! -e $SITE_SERVED_CHECKOUT/$marker && ! -L $SITE_SERVED_CHECKOUT/$marker ]] \
        || die 'disposable site: served-checkout marker is present'
    done
    [[ $SITE_PROXY_PORT =~ ^34[0-9]{2}$ && ${SITE_APP_URL##*:} =~ ^34[0-9]{2}$ ]] \
      || die 'disposable site: app and proxy ports must be in 3400–3499'
    case $SITE_HOST in
      127.0.0.1|localhost|?*.test|?*.invalid) ;;
      *) die 'disposable site: SITE_HOST must be loopback or a test hostname' ;;
    esac
    [[ -n ${SCOPESIGMA_DEPLOY_SITE_FILE:-} ]] || die 'disposable site: an explicit non-default site file is required'
    DEPLOY_DISPOSABLE_PG_PORT=$(deploy_check disposable-paths "$2" "$SITE_SIGN_IN_STATE_FILE" "$SITE_COMPOSE_OVERRIDE" \
      "$SITE_IMAGE_PREFIX" "$SITE_SERVED_CHECKOUT" "$SITE_USB_MOUNT" "$SITE_USB_DIR") \
      || die 'disposable site: invalid site file, sign-in state path or Compose override'
    disposable_backup_ready || die 'disposable site: backup medium must be an unmounted, unlabelled scratch directory'
    DEPLOY_IMAGE_PREFIX=$SITE_IMAGE_PREFIX DEPLOY_PROXY_PORT=$SITE_PROXY_PORT
    # A one-component suffix cannot overlap the dev -migrate image of a -main worktree.
    DEPLOY_MIGRATE_REPO=$DEPLOY_IMAGE_PREFIX-migration
  elif [[ ${SITE_KIND:-} == disposable ]]; then
    case $phase in
      checkout)
        if [[ ${2:-} == allow-quarantine ]] && deploy_check env-quarantined 2>/dev/null; then
          project=$DEPLOY_IMAGE_PREFIX  # already verified against the private init identity
        else
          project=$(deploy_check env-value .env COMPOSE_PROJECT_NAME) \
            || die 'disposable site: could not read COMPOSE_PROJECT_NAME'
          [[ $project == "$DEPLOY_IMAGE_PREFIX" ]] || die 'disposable site: COMPOSE_PROJECT_NAME differs from SITE_IMAGE_PREFIX'
        fi
        export DEPLOY_COMPOSE_PROJECT=$project ;;
      postgres)
        cid=${2:-}
        if [[ -z $cid ]]; then
          cid=$(deploy_compose ps -q postgres) || die 'disposable site: could not locate postgres'
        fi
        project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$cid") \
          || die 'disposable site: could not inspect the postgres project label'
        [[ $project == "$DEPLOY_IMAGE_PREFIX" ]] || die 'disposable site: postgres project label differs from SITE_IMAGE_PREFIX' ;;
    esac
  fi
}

disposable_scratch_filesystem() {
  local mount fs
  mount=$(findmnt -n -o TARGET --target "$1" | LC_ALL=C sort -u) || return 1
  if [[ $mount == /tmp ]]; then
    fs=$(findmnt -n -o FSTYPE --target "$1" | LC_ALL=C sort -u) || return 1
    [[ $fs == tmpfs ]]
  else
    [[ $mount == / ]]
  fi
}

disposable_backup_ready() {
  local rc directory
  [[ -z $SITE_USB_LABEL && $SITE_USB_MOUNT == /* && -d $SITE_USB_MOUNT && ! -L $SITE_USB_MOUNT ]] || return 1
  [[ $SITE_USB_DIR =~ ^[a-zA-Z0-9_-]+$ && -d $SITE_USB_MOUNT/$SITE_USB_DIR && ! -L $SITE_USB_MOUNT/$SITE_USB_DIR ]] || return 1
  # util-linux mountpoint returns 32 for a non-mount and 1 for a system error.
  for directory in "$SITE_USB_MOUNT" "$SITE_USB_MOUNT/$SITE_USB_DIR"; do
    status_of rc mountpoint -q "$directory"
    [[ $rc == 32 ]] && disposable_scratch_filesystem "$directory" || return 1
  done
}

require_served_marker() {
  local root=$1
  if ! { { test -f "$root/.scopesigma-served-checkout" && test ! -L "$root/.scopesigma-served-checkout"; } ||
         { test -f "$root/.scopedelta-served-checkout" && test ! -L "$root/.scopedelta-served-checkout"; }; }; then
    die 'DEPLOY REFUSED: served-checkout marker missing or invalid.'
  fi
}

# enter_served_checkout: cd into the served checkout and refuse anything else (docs/11 served-checkout marker).
enter_served_checkout() {
  cd "$SITE_SERVED_CHECKOUT" || die "cannot enter $SITE_SERVED_CHECKOUT"
  if [[ ${SITE_KIND:-} == disposable ]]; then
    site_mode_guard checkout "${1:-}"
    return 0
  fi
  require_served_marker .
}

runtime_repository() {
  if [[ $1 == main-migrate ]]; then
    printf '%s\n' "$DEPLOY_MIGRATE_REPO"
  else
    printf '%s-%s\n' "$DEPLOY_IMAGE_PREFIX" "$1"
  fi
}

# Threat model: guard accidental production access and writes from containers.
# The host operator account is trusted.
disposable_snapshot_directory() {
  local private=$SITE_SERVED_CHECKOUT/reports/private/disposable-site
  local staging=$SITE_SERVED_CHECKOUT/.tmp/disposable-compose parent abandoned
  take_ship_lock 3600 1
  for parent in "$SITE_SERVED_CHECKOUT/.tmp" "$staging"; do
    [[ ! -L $parent ]] || return 1
    mkdir -m 700 -p -- "$parent" || return 1
  done
  git check-ignore -q -- "$staging/" || return 1
  chmod 700 -- "$staging" || return 1
  # Also scrub the former snapshot location before any private evidence is archived.
  for abandoned in "$private"/compose-run.* "$staging"/compose-run.*; do
    if [[ -e $abandoned || -L $abandoned ]]; then rm -rf -- "$abandoned" || return 1; fi
  done
  DEPLOY_COMPOSE_DIR=$(mktemp -d "$staging/compose-run.XXXXXXXX") || return 1
  trap 'rm -rf -- "$DEPLOY_COMPOSE_DIR"' EXIT
}

# Each settings phase renders once. Runtime calls receive the exact validated bytes.
disposable_compose_ready() {
  if [[ $SITE_KIND != disposable ]]; then return 0; fi
  local input=${1:-.env} file sum
  if [[ ! -d ${DEPLOY_COMPOSE_DIR:-} ]]; then disposable_snapshot_directory || return 1; fi
  file=$(mktemp --suffix=.json "$DEPLOY_COMPOSE_DIR/compose.XXXXXXXX") || return 1
  if ! COMPOSE_PROJECT_NAME=$DEPLOY_COMPOSE_PROJECT docker compose --project-directory "$PWD" \
      --project-name "$DEPLOY_COMPOSE_PROJECT" --env-file "$input" --profile pilot --profile tools --profile rehearsal \
      -f compose.yaml -f compose.isolated.yaml -f compose.pilot.yaml -f "$SITE_COMPOSE_OVERRIDE" \
      config --format json > "$file" 2>/dev/null; then
    printf 'STOP: could not render disposable Compose configuration\n' >&2
    return 1
  fi
  sum=$(deploy_check disposable-compose "$DEPLOY_IMAGE_PREFIX" "$SITE_SERVED_CHECKOUT" "$SITE_USB_MOUNT" \
    "$DEPLOY_DISPOSABLE_PG_PORT" "${SITE_APP_URL##*:}" "$SITE_PROXY_PORT" < "$file") || return 1
  export DEPLOY_COMPOSE_SNAPSHOT=$file DEPLOY_COMPOSE_SHA256=$sum
}

deploy_compose() {
  if [[ ${SITE_KIND:-} != disposable ]]; then
    docker compose "$@"
    # Bash 5.2 can return the status that triggered ERR if no status is given.
    return "$?"
  fi
  # Keep the production profile arguments at call sites. The snapshot already includes those profiles.
  while [[ ${1:-} == --profile && $# -ge 2 ]]; do shift 2; done
  local arg
  for arg in "$@"; do
    case $arg in
      -f|-f?*|--file|--file=*|-p|-p?*|--project-name|--project-name=*|--project-directory|--project-directory=*|--env-file|--env-file=*)
        printf 'STOP: cannot override the validated Compose command line\n' >&2
        return 1 ;;
    esac
  done
  deploy_check disposable-exec "${DEPLOY_COMPOSE_SNAPSHOT:-}" "${DEPLOY_COMPOSE_SHA256:-}" \
    "$PWD" "$DEPLOY_COMPOSE_PROJECT" "$@"
}

# Paths Compose and the operations tooling read from the served checkout; they must equal the target revision.
# shellcheck disable=SC2034 # used by the scripts that source this file
SERVED_RUNTIME_PATHS=(compose.yaml compose.pilot.yaml compose.local.yaml compose.isolated.yaml scripts docker Dockerfile
  .dockerignore .env.example drizzle package.json pnpm-lock.yaml pnpm-workspace.yaml next.config.ts)

image_id() { docker image inspect -f '{{.Id}}' "$1"; }

# assert_image_id REF ID: fail (top-level) unless REF resolves to ID.
assert_image_id() {
  local have
  have=$(image_id "$1")
  [[ $have == "$2" ]] || die "$1 is $have, expected $2"
}

app_get() {
  local endpoint=$1
  shift
  curl -fsS --max-time "$DEPLOY_CURL_MAX_TIME" "${DEPLOY_DIRECT_CURL_ARGS[@]}" -H "Host: $SITE_HOST" "$@" "$SITE_APP_URL$endpoint"
}

# usb_ready: the D-132 medium is mounted with the expected label and file system.
usb_ready() {
  local fstype source want
  if [[ $SITE_KIND == disposable ]]; then
    disposable_backup_ready
    return
  fi
  mountpoint -q "$SITE_USB_MOUNT" || return 1
  fstype=$(findmnt -n -o FSTYPE --mountpoint "$SITE_USB_MOUNT") || return 1
  source=$(findmnt -n -o SOURCE --mountpoint "$SITE_USB_MOUNT") || return 1
  want=$(realpath -e "$SITE_USB_LABEL_DIR/$SITE_USB_LABEL") || return 1
  [[ $fstype == "$SITE_USB_FSTYPE" && $source == "$want" ]]
}

deploy_check() { python3 -I "$DEPLOY_LIB_DIR/checks.py" "$@"; }

check_new_deploy_evidence() { deploy_check state-distinct-evidence "$SITE_SIGN_IN_STATE_FILE" "$E"; }

MIGRATIONS_SQL=$'select id, hash, created_at from drizzle.__drizzle_migrations order by id desc limit 1;\nselect count(*) from drizzle.__drizzle_migrations;'
MIGRATION_LEDGER_SQL='select hash, created_at from drizzle.__drizzle_migrations order by id;'
PROJECTS_SQL='select id, code, status, hidden from projects order by code;'
COUNTERS_SQL='select code, change_sequence from projects order by code;'
# Resolve the relations before executing a statement that references them. Old local
# installations can lack both the grants table and the identity source column.
read_latch_evidence() {
  read_db <<'SQL'
select case when to_regclass('public.users') is not null and exists (
  select 1 from pg_attribute where attrelid=to_regclass('public.users') and attname='identity_source' and not attisdropped
) then $$select exists (select 1 from public.users where identity_source::text='ENTRA')$$ else 'select false' end
\gexec
select case when to_regclass('public.system_admin_grants') is not null
  then 'select exists (select 1 from public.system_admin_grants)' else 'select false' end
\gexec
SQL
}

read_db() {
  if [[ ${SITE_KIND:-} == disposable ]]; then
    local sql
    sql=$(cat) || return 1
    deploy_compose exec -T postgres sh -c 'printf "%s\n" "$1" | psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F "|" -f -' bash "$sql"
    return "$?"
  fi
  deploy_compose exec -T postgres sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F "|" -f -'
}

pilot_env() { deploy_compose --profile pilot exec -T pilot printenv "$1"; }

read_env_mode() {
  local result
  result=$(deploy_check sign-in-env "$1") || return 1
  result=${result%% *}
  printf '%s\n' "${result#mode=}"
}

read_pilot_mode() {
  local mode rc=0
  mode=$(pilot_env SCOPESIGMA_SIGN_IN) || rc=$?
  if [[ $rc == 1 && -z $mode ]]; then mode=unprotected-local; elif [[ $rc != 0 ]]; then return 1; fi
  [[ $mode == entra || $mode == unprotected-local ]] || return 1
  printf '%s\n' "$mode" > "$E/container-mode.txt" || return 1
  printf '%s\n' "$mode"
}

read_sign_in_guard() {
  local guard runtime_mode db rc=0
  LATCHED=0
  guard=$(deploy_check state-show "$SITE_SIGN_IN_STATE_FILE") || { guard=unknown; rc=1; }
  read -r SIGN_IN_STATE ENFORCING_REV ENFORCING_PILOT ENFORCING_OPS ENFORCING_MIGRATE STOPPED_REV STOPPED_PILOT STOPPED_OPS STOPPED_MIGRATE <<< "$guard"
  if [[ $SIGN_IN_STATE != unprotected ]]; then
    LATCHED=1
    if [[ $SIGN_IN_STATE != unknown ]]; then
      deploy_check snapshot "$SITE_SIGN_IN_STATE_FILE" "$E/sign-in-state.json" true || rc=1
    fi
  fi
  LIVE_MODE=$(read_env_mode .env) || rc=1
  [[ $LIVE_MODE != entra ]] || LATCHED=1
  PILOT_CID=$(deploy_compose ps -q pilot 2>/dev/null) || return 1
  if [[ -n $PILOT_CID ]]; then
    runtime_mode=$(read_pilot_mode 2>/dev/null) || rc=1
    [[ $runtime_mode != entra ]] || LATCHED=1
  fi
  read_latch_evidence > "$E/sign-in-db-evidence.txt" 2>/dev/null || return 1
  db=$(< "$E/sign-in-db-evidence.txt")
  case $db in
    $'f\nf') ;;
    $'f\nt'|$'t\nf'|$'t\nt') LATCHED=1 ;;
    *) return 1 ;;
  esac
  if [[ -n $PILOT_CID && $runtime_mode != "$LIVE_MODE" ]]; then
    echo 'live runtime differs from .env; reconcile' >&2
    return 1
  fi
  return "$rc"
}

check_pilot_identity() {
  local cid actual
  cid=$(deploy_compose ps -q pilot) || return 1
  [[ -n $cid ]] || return 1
  actual=$(docker inspect -f '{{.Image}}' "$cid") || return 1
  [[ $actual == "$2" ]] || return 1
  actual=$(pilot_env SOURCE_REVISION) || return 1
  [[ $actual == "$1" ]] || return 1
  actual=$(read_pilot_mode) || return 1
  [[ $actual == "$3" ]]
}

check_readiness() {
  # Capture privately in memory and record only the validated response summary.
  local body
  body=$(app_get /api/health) || return 1
  deploy_check health /dev/stdin <<< "$body" > "$1"
}

verify_expected_migration_ledger() {
  local expected=${1:-$E/migrations-expected-ledger.txt}
  if [[ ! -f $expected || -L $expected ]]; then
    printf 'missing migration ledger evidence or invalid file: %s\n' "$expected" >&2
    return 1
  fi
  read_db <<< "$MIGRATION_LEDGER_SQL" > "$E/migrations-observed-ledger.txt" || return 1
  cmp -s "$expected" "$E/migrations-observed-ledger.txt"
}

verify_rollback_migrations() {
  local want=$E/migrations-before.txt
  if [[ ${KEEP_NEW_OPERATIONS:-0} == 1 ]]; then want=$E/migrations-after.txt; fi
  read_db <<< "$MIGRATIONS_SQL" > "$E/migrations-rollback.txt" || return 1
  if [[ ${RECOVER:-0} == 1 ]]; then
    if [[ ${KEEP_NEW_OPERATIONS:-0} == 1 ]]; then
      verify_expected_migration_ledger || return 1
    else
      verify_expected_migration_ledger "$E/migrations-ledger-before.txt" || return 1
    fi
  fi
  if [[ ${RECOVER:-0} == 1 && ${KEEP_NEW_OPERATIONS:-0} == 1 && ! -e $want && ! -L $want ]]; then
    # SIGKILL may leave no after snapshot. Only the ledger planned before migrate
    # can authorize this comparison. An existing snapshot must match byte-for-byte.
    ! cmp -s "$E/migrations-before.txt" "$E/migrations-rollback.txt" &&
      deploy_check migrations "$E/migrations-rollback.txt" >/dev/null
  else
    [[ -f $want && ! -L $want ]] && cmp -s "$want" "$E/migrations-rollback.txt"
  fi
}

enforcing_runtime_matches() {
  [[ $SIGN_IN_STATE == enforcing ]] || return 1
  check_pilot_identity "$ENFORCING_REV" "$ENFORCING_PILOT" entra || return 1
  read_forward_images || return 1
  [[ $FORWARD_PILOT == "$ENFORCING_PILOT" && $FORWARD_OPS == "$ENFORCING_OPS" && $FORWARD_MIGRATE == "$ENFORCING_MIGRATE" ]] || return 1
  deploy_check state-matches-env "$SITE_SIGN_IN_STATE_FILE" lastEnforcing .env
}

can_roll_back_enforcing() {
  local env_mode env_rev pilot ops migrate recorded
  [[ $SIGN_IN_STATE == enforcing ]] || return 1
  if [[ ${ROLLBACK_TARGET:-lastEnforcing} == previousEnforcing ]]; then
    enforcing_runtime_matches || return 1
  fi
  [[ -f $E/env-before && ! -L $E/env-before ]] || return 1
  env_mode=$(read_env_mode "$E/env-before") || return 1
  [[ $env_mode == entra ]] || return 1
  env_rev=$(deploy_check env-value "$E/env-before" SOURCE_REVISION) || return 1
  [[ $env_rev == "$PREV_FULL" ]] || return 1
  pilot=$(image_id "$DEPLOY_IMAGE_PREFIX-pilot:dell-rollback-$P") || return 1
  ops=$(image_id "$DEPLOY_IMAGE_PREFIX-operations:dell-rollback-$P") || return 1
  migrate=$(image_id "$DEPLOY_MIGRATE_REPO:dell-rollback-$P") || return 1
  recorded=$(deploy_check state-runtime "$SITE_SIGN_IN_STATE_FILE" "${ROLLBACK_TARGET:-lastEnforcing}") || return 1
  [[ $recorded == "$PREV_FULL $pilot $ops $migrate" ]] || return 1
  deploy_check state-matches-env "$SITE_SIGN_IN_STATE_FILE" "${ROLLBACK_TARGET:-lastEnforcing}" "$E/env-before" || return 1
  verify_rollback_migrations
}

read_forward_images() {
  FORWARD_PILOT=$(image_id "$DEPLOY_IMAGE_PREFIX-pilot:dell") || return 1
  FORWARD_OPS=$(image_id "$DEPLOY_IMAGE_PREFIX-operations:dell") || return 1
  FORWARD_MIGRATE=$(image_id "$DEPLOY_MIGRATE_REPO:latest") || return 1
}

tag_runtime_images() {
  docker image tag "$1" "$DEPLOY_IMAGE_PREFIX-pilot:dell" || return 1
  docker image tag "$2" "$DEPLOY_IMAGE_PREFIX-operations:dell" || return 1
  docker image tag "$3" "$DEPLOY_MIGRATE_REPO:latest"
}

restore_cutover_for_shutdown() {
  local images pilot ops migrate
  images=$(deploy_check cutover-restore "$SITE_SIGN_IN_STATE_FILE") || return 1
  if [[ $SITE_KIND == disposable ]]; then
    if [[ $(deploy_check env-value .env COMPOSE_PROJECT_NAME) != "$DEPLOY_IMAGE_PREFIX" ]] || ! disposable_compose_ready; then
      deploy_check env-quarantine "$E" || true
      return 1
    fi
  fi
  read -r pilot ops migrate <<< "$images"
  tag_runtime_images "$pilot" "$ops" "$migrate" > "$E/shutdown-tags.txt" 2>&1
}

remove_shutdown_pilots() {
  local stop_rc=$1
  local containers cid image rc=0
  local -a remove=(docker rm)
  [[ $stop_rc == 0 ]] || remove+=(-f)
  containers=$(deploy_compose ps -a -q pilot 2>/dev/null) || return 1
  if [[ -n $containers ]]; then
    while IFS= read -r cid; do
      image=$(docker inspect -f '{{.Image}}' "$cid") || rc=1
      printf 'pilot container %s image %s\n' "$cid" "$image"
      "${remove[@]}" "$cid" || rc=1
    done <<< "$containers"
  fi
  containers=$(deploy_compose ps -a -q pilot 2>/dev/null) || return 1
  [[ -z $containers && $rc == 0 ]]
}

shutdown_access() {
  local cid curl_rc stop_rc mode rc=0 revision pilot ops migrate removal_log quarantine=0
  ROLLBACK_OUTCOME='ACCESS SHUTDOWN INCOMPLETE: stop and report'
  # A failure between writing the first latch and replacing .env must still stop access.
  # Install the already-validated enforcing inputs if available, even on that failure path.
  status_of stop_rc deploy_compose stop --timeout 30 pilot >/dev/null 2>&1
  printf 'compose stop exit %s\n' "$stop_rc" > "$E/shutdown-stop.txt" || rc=1
  [[ $stop_rc == 0 ]] || rc=1
  if [[ ${SIGN_IN_STATE:-} == cutover-started || ${CUTOVER_STARTED:-0} == 1 ]]; then
    restore_cutover_for_shutdown || { rc=1; quarantine=1; }
  elif [[ ${ENFORCING_RESTORE_ATTEMPTED:-0} == 1 ]]; then
    # Keep the failed forward runtime available for diagnosis, with access stopped.
    tag_runtime_images "$FORWARD_PILOT" "$FORWARD_OPS" "$FORWARD_MIGRATE" > "$E/shutdown-tags.txt" 2>&1 || rc=1
    if [[ -f $E/env-after ]]; then
      mode=$(read_env_mode "$E/env-after") || mode=''
      if [[ $mode == entra ]]; then
        deploy_check snapshot "$E/env-after" .env true || rc=1
      fi
    fi
  fi
  mode=$(read_env_mode .env) || mode=''
  if [[ $mode != entra ]]; then
    echo 'No verified enforcing environment is installed; keep ingress closed and do not start pilot.' >&2
    rc=1 quarantine=1
  fi
  # Capture image IDs before removing containers. Removal still proceeds when
  # evidence collection fails so a saved local container cannot be restarted.
  revision=$(deploy_check env-value .env SOURCE_REVISION) || rc=1
  pilot=$(image_id "$DEPLOY_IMAGE_PREFIX-pilot:dell") || rc=1
  ops=$(image_id "$DEPLOY_IMAGE_PREFIX-operations:dell") || rc=1
  migrate=$(image_id "$DEPLOY_MIGRATE_REPO:latest") || rc=1
  printf 'pilot %s\noperations %s\nmain-migrate %s\n' "$pilot" "$ops" "$migrate" > "$E/shutdown-images.txt" || rc=1
  # Remove the containers even if the evidence file cannot be opened or written.
  removal_log=$(remove_shutdown_pilots "$stop_rc" 2>&1) || rc=1
  if ! printf '%s' "${removal_log:+$removal_log$'\n'}" > "$E/shutdown-remove.txt"; then
    rc=1
    printf '%s\n' "$removal_log" >&2
  fi
  cid=$(deploy_compose ps -q pilot 2>/dev/null) || rc=1
  [[ -z $cid ]] || rc=1
  printf '%s\n' "$cid" > "$E/shutdown-running-pilot.txt"
  status_of curl_rc curl -sS --max-time "$DEPLOY_CURL_MAX_TIME" "${DEPLOY_DIRECT_CURL_ARGS[@]}" -o /dev/null -H "Host: $SITE_HOST" "$SITE_APP_URL/api/health" \
    2> "$E/shutdown-port.txt"
  printf 'curl exit %s\n' "$curl_rc" >> "$E/shutdown-port.txt"
  [[ $curl_rc == 7 ]] || rc=1
  deploy_check caddy-down > "$E/shutdown-caddy.txt" || rc=1
  if read_db <<< "$COUNTERS_SQL" > "$E/counters-shutdown.txt" 2>/dev/null; then
    if [[ -f $E/counters-before.txt ]] && ! cmp -s "$E/counters-before.txt" "$E/counters-shutdown.txt"; then
      echo 'Project counters differ from pre-deploy evidence; reconcile before reopening access.' >&2
    fi
  else
    echo 'Project counters unavailable after access shutdown; reconcile before reopening access.' >&2
  fi
  if [[ $quarantine == 1 ]]; then
    deploy_check env-quarantine "$E" || return 1
    echo 'Deployment environment quarantined; Compose requires verified Entra settings before startup.' >&2
  fi
  if [[ $rc == 0 ]]; then
    deploy_check state-write "$SITE_SIGN_IN_STATE_FILE" "$E" shut-down "$revision" "$pilot" "$ops" "$migrate" || return 1
    deploy_check sign-in-record "$E" "${TRANSITION:-rollback}" "$SITE_SIGN_IN_STATE_FILE" "$mode" || return 1
    ROLLBACK_OUTCOME='ACCESS SHUT DOWN (no enforcing rollback target); keep ingress closed'
  fi
  [[ $rc == 0 ]]
}

# ---- rollback (image-only, never touches the database) ----
# Globals used: E (evidence dir), P (7-hex previous revision), SWITCHED, MIGRATED, KEEP_NEW_OPERATIONS.
ROLLBACK_RAN=0
rollback_images_and_env() {
  if [[ ${LATCHED:-0} == 1 ]]; then
    if [[ ${SWITCHED:-0} == 0 && ${MIGRATED:-0} == 0 ]] && cmp -s .env "$E/env-before" \
      && enforcing_runtime_matches && check_readiness "$E/retained-health.txt"; then
      ROLLBACK_OUTCOME='VERIFIED ENFORCING RUNTIME RETAINED (deploy failed before switch)'
      return 0
    fi
    if can_roll_back_enforcing && read_forward_images; then
      ENFORCING_RESTORE_ATTEMPTED=1
      if restore_images_and_env entra && record_enforcing_rollback; then
        ROLLBACK_OUTCOME='ROLLBACK PASS (enforcing)'
        return 0
      fi
    fi
    shutdown_access
    return 1
  fi
  restore_images_and_env unprotected-local
}

record_enforcing_rollback() {
  local operations
  operations=$(image_id "$DEPLOY_IMAGE_PREFIX-operations:dell") || return 1
  deploy_check state-restore "$SITE_SIGN_IN_STATE_FILE" "$E" "${ROLLBACK_TARGET:-lastEnforcing}" "$operations" || return 1
  deploy_check sign-in-record "$E" "${TRANSITION:-rollback}" "$SITE_SIGN_IN_STATE_FILE" entra
}

restore_images_and_env() {
  local mode=$1 rc=0 rollback_pilot
  log 'ROLLBACK START'
  echo "rollback pid $$ switched=${SWITCHED:-0} migrated=${MIGRATED:-0}" >> "$E/rollback.log"
  if [[ -f $E/env-before ]]; then
    local private_input=false
    if [[ $mode == entra ]]; then private_input=true; fi
    if ! deploy_check snapshot "$E/env-before" .env "$private_input"; then
      if [[ $mode == entra ]]; then return 1; fi
      rc=1
    fi
  fi
  disposable_compose_ready >> "$E/rollback.log" 2>&1 || return 1
  docker image tag "$DEPLOY_IMAGE_PREFIX-pilot:dell-rollback-$P" "$DEPLOY_IMAGE_PREFIX-pilot:dell" || rc=1
  if [[ ${KEEP_NEW_OPERATIONS:-0} == 1 ]]; then
    echo 'operations:dell kept for the crossable migration' >> "$E/rollback.log"
  else
    docker image tag "$DEPLOY_IMAGE_PREFIX-operations:dell-rollback-$P" "$DEPLOY_IMAGE_PREFIX-operations:dell" || rc=1
  fi
  docker image tag "$DEPLOY_MIGRATE_REPO:dell-rollback-$P" "$DEPLOY_MIGRATE_REPO:latest" || rc=1
  if [[ $mode == entra && $rc != 0 ]]; then return 1; fi
  if [[ ${SWITCHED:-0} == 1 || $mode == entra ]]; then
    if bash "$DEPLOY_LIB_DIR/precheck.sh" > "$E/rollback-precheck.txt"; then
      deploy_compose up -d --no-deps --no-build --pull never --wait --wait-timeout "$DEPLOY_WAIT_TIMEOUT" pilot \
        || { echo "compose up --wait failed or timed out (limit ${DEPLOY_WAIT_TIMEOUT} s, exit $?)" >> "$E/rollback.log"; rc=1; }
    else
      echo 'precheck failed: pilot NOT restarted (postgres would be recreated); stop and report' >> "$E/rollback.log"; rc=1
    fi
    bash "$DEPLOY_LIB_DIR/probes.sh" > "$E/rollback-probes.txt" 2>&1 \
      || { echo "probes failed or timed out (exit $?, see rollback-probes.txt)" >> "$E/rollback.log"; rc=1; }
    rollback_pilot=$(image_id "$DEPLOY_IMAGE_PREFIX-pilot:dell-rollback-$P") || rc=1
    check_pilot_identity "$PREV_FULL" "$rollback_pilot" "$mode" >> "$E/rollback.log" 2>&1 || rc=1
    check_readiness "$E/rollback-health.txt" >> "$E/rollback.log" 2>&1 || rc=1
    if [[ $mode == entra ]]; then
      read_db <<< "$PROJECTS_SQL" > "$E/rollback-projects.txt" || rc=1
      deploy_check entra-smoke "$E/rollback-smoke.json" "$E/rollback-projects.txt" >> "$E/rollback.log" 2>&1 || rc=1
      verify_rollback_migrations || rc=1
      read_db <<< "$COUNTERS_SQL" > "$E/counters-rollback.txt" || rc=1
      if [[ -f $E/counters-before.txt ]]; then cmp -s "$E/counters-before.txt" "$E/counters-rollback.txt" || rc=1; fi
    else
      app_get /api/about > "$E/rollback-about.json" \
        || { echo "About request failed (curl exit $?; 28 = timed out after ${DEPLOY_CURL_MAX_TIME} s)" >> "$E/rollback.log"; rc=1; }
      python3 -I "$DEPLOY_LIB_DIR/checks.py" about-revision "$E/rollback-about.json" "$P" >> "$E/rollback.log" 2>&1 || rc=1
    fi
  fi
  log "ROLLBACK END rc=$rc"
  return "$rc"
}

# db-migrate can exit after Drizzle commits, for example while provisioning roles.
# Check the schema before restoring its previous operations image.
reconcile_failed_crossable_migration() {
  local actual=$E/migrations-failed.txt
  read_db <<< "$MIGRATIONS_SQL" > "$actual" || return 1
  if cmp -s "$E/migrations-before.txt" "$actual"; then return 0; fi
  deploy_check migrations "$actual" "$EXPECT_MIGRATIONS" > "$E/migrations-applied-after.txt" || return 1
  verify_expected_migration_ledger || return 1
  deploy_check snapshot "$actual" "$E/migrations-after.txt" || return 1
  KEEP_NEW_OPERATIONS=1
}

# INT/TERM/HUP (tool timeout, SSH hang-up, Ctrl-C) roll back too; run deploys detached anyway (setsid/nohup).
install_rollback_trap() {
  DEPLOY_TRAP_ACTIVE=1
  trap rollback_on_error ERR
  trap 'rollback_on_error 130' INT; trap 'rollback_on_error 143' TERM; trap 'rollback_on_error 129' HUP
}
remove_rollback_trap() { trap - ERR INT TERM HUP; DEPLOY_TRAP_ACTIVE=0; }

rollback_on_error() {
  # shellcheck disable=SC2319 # the status of the command that fired the trap
  local code=$?
  [[ -z ${1:-} ]] || code=$1
  # set -E: subshells inherit this trap. Only the top-level shell may roll back; a subshell exits with the
  # failing status and the failing command in the main shell then fires this trap here.
  if [[ $BASHPID != "$$" ]]; then exit "$code"; fi
  # Ignore further INT/TERM/HUP while rolling back (a second Ctrl-C or tool-timeout TERM must not stop it halfway);
  # children such as `docker compose up` inherit the ignore.
  trap - ERR; trap '' INT TERM HUP; DEPLOY_TRAP_ACTIVE=0
  set +e
  if [[ $ROLLBACK_RAN == 1 ]]; then exit "$code"; fi
  ROLLBACK_RAN=1
  local how=ok
  if [[ ${MIGRATION:-none} == crossable && $MIGRATED == 1 && $KEEP_NEW_OPERATIONS == 0 ]] &&
      ! reconcile_failed_crossable_migration; then
    KEEP_NEW_OPERATIONS=1
    how='INCOMPLETE (see rollback.log)'
    echo 'Cannot verify the schema after the failed migration; operations image was left in place for reconciliation.' >> "$E/rollback.log"
  fi
  rollback_images_and_env || how='INCOMPLETE (see rollback.log)'
  if [[ ${LATCHED:-0} == 1 ]]; then
    echo "DEPLOY FAILED (exit $code, line ${BASH_LINENO[0]}); $ROLLBACK_OUTCOME" > "$E/result.txt"
  else
    echo "DEPLOY FAILED (exit $code, line ${BASH_LINENO[0]}); rollback $how; previous image tags/.env restored (runtime switch=${SWITCHED:-0}, migrated=${MIGRATED:-0})" > "$E/result.txt"
  fi
  cat "$E/result.txt" >&2
  exit "$code"
}
