#!/usr/bin/env bash
# Prepare a private, synthetic site for the recorded deploy scripts (#643).
set -euo pipefail
umask 077
USAGE='disposable-site.sh init <isolated-worktree> <proxy-port> <postgres-port> <mock-port> | bootstrap <isolated-worktree> --rev <40-hex> | destroy <isolated-worktree>'
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
DEPLOY_LIB_DIR=$scripts/ops/deploy
# shellcheck source=scripts/ops/deploy/lib.sh
source "$DEPLOY_LIB_DIR/lib.sh"
# shellcheck source=scripts/lib/served-checkout.sh
source "$scripts/lib/served-checkout.sh"

[[ $# -ge 2 ]] || usage
command=$1
cd -- "$2" || die 'cannot enter the isolated worktree'
root=$(pwd -P)
shift 2
! is_served_checkout "$root" || die 'disposable site refuses a served checkout'
[[ $(git rev-parse --show-toplevel) == "$root" && $(git rev-parse --git-dir) != "$(git rev-parse --git-common-dir)" ]] \
  || die 'a linked Git worktree is required'
for ignored in .env .scopesigma-disposable-site reports/private/; do
  git check-ignore -q "$ignored" || die "private site path must be gitignored: $ignored"
done
[[ -z ${DOCKER_HOST:-} && -z ${DOCKER_CONTEXT:-} ]] || die 'unset DOCKER_HOST and DOCKER_CONTEXT'
private=reports/private/disposable-site
for directory in reports reports/private "$private"; do
  [[ ! -L $directory ]] || die "refusing symlink: $directory"
done
compose_env=.env
if [[ $command == destroy ]] && deploy_check env-quarantined 2>/dev/null; then
  compose_env=$private/env-isolated
fi
[[ -f $compose_env && ! -L $compose_env ]] && grep -Fxq '# scopesigma-isolated-dev-env' "$compose_env" \
  || die 'first initialize the worktree with scripts/isolated-dev-env.sh'
project=$(deploy_check env-value "$compose_env" COMPOSE_PROJECT_NAME)
worktree_name=$(basename -- "$root" | LC_ALL=C tr '[:upper:]' '[:lower:]' |
  LC_ALL=C sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//')
[[ -n $worktree_name && $project == "scopesigma-dev-$worktree_name" ]] \
  || die 'disposable site requires the isolated project name for this worktree'
marker=.scopesigma-disposable-site
override=$private/compose.yaml
site=$root/$private/site.env
export SCOPESIGMA_DEPLOY_SITE_FILE=$site

case $command in
  init)
    [[ $# == 3 ]] || usage
    proxy=$1 pg=$2 mock=$3
    app=$(sed -n 's/^SCOPESIGMA_PORT=//p' .env)
    ports=("$app" "$proxy" "$pg" "$mock")
    for port in "${ports[@]}"; do
      [[ $port =~ ^34[0-9]{2}$ ]] || die 'all disposable ports must be in 3400–3499'
    done
    [[ $(printf '%s\n' "${ports[@]}" | sort -u | wc -l) == 4 ]] || die 'disposable ports must be distinct'
    [[ ! -e $private && ! -e $marker && ! -L $marker ]] || die 'destroy the previous disposable site first'
    [[ $(sed -n 's/^COMPOSE_FILE=//p' .env) == compose.yaml:compose.isolated.yaml &&
       -z $(sed -n 's/^COMPOSE_PROFILES=//p' .env) ]] || die 'expected the original isolated Compose settings'
    for file in compose.yaml compose.isolated.yaml compose.pilot.yaml; do
      [[ -f $file && ! -L $file ]] || die "missing or invalid $file"
    done
    scratch_parent=$(scopesigma_realpath "${TMPDIR:-/tmp}")
    if [[ $scratch_parent == "$root" || $scratch_parent == "$root/"* ]] || is_served_checkout "$scratch_parent"; then
      die 'scratch backups require a temporary directory outside the worktree and served checkout'
    fi
    disposable_scratch_filesystem "$scratch_parent" || die 'scratch backups require the root filesystem or /tmp tmpfs'
    mkdir -m 700 -p -- reports/private
    mkdir -m 700 -- "$private"
    scratch='' staged_env=''
    trap 'rm -f -- "$marker" ${staged_env:+"$staged_env"}
      rm -rf -- ${scratch:+"$scratch"} "$private"' EXIT
    mkdir -m 700 -- "$private/mock-input" "$private/mock-output"
    scratch=$(mktemp -d "$scratch_parent/scopesigma-disposable-backup.XXXXXXXX")
    mkdir -m 700 "$scratch/backups"
    cat > "$override" <<YAML
x-isolated-owner: &isolated-owner
  scopesigma.isolated.owner: "\${SCOPESIGMA_ISOLATED_OWNER_TOKEN:-}"

services:
  app:
    # This service only builds the dev image for the mock.
    volumes: !reset []
  postgres:
    ports: ["127.0.0.1:$pg:5432"]
  migrate:
    image: $project-migration:latest
  operations:
    image: $project-operations:dell
  pilot:
    labels: *isolated-owner
    image: $project-pilot:dell
    restart: "no"
    network_mode: host
    ports: !reset []
    environment:
      HOSTNAME: 127.0.0.1
      PORT: "$app"
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:$app/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
  mock-entra:
    labels: *isolated-owner
    profiles: ["rehearsal"]
    image: $project-app:latest
    user: "$(id -u):$(id -g)"
    network_mode: host
    volumes:
      - ./$private/mock-input:/claims:ro
      - ./$private/mock-output:/settings
    command: ["node", "--import", "tsx", "tests/support/mock-entra/rehearsal.ts", "https://127.0.0.1:$proxy", "$mock", "/claims", "/settings"]
  caddy:
    labels: *isolated-owner
    profiles: ["rehearsal"]
    image: caddy:2.11.2-alpine@sha256:834468128c7696cec0ceea6172f7d692daf645ae51983ca76e39da54a97c570d
    network_mode: host
    volumes:
      - ./$private/Caddyfile:/etc/caddy/Caddyfile:ro
      - ./$private/Caddyfile.maintenance:/etc/caddy/Caddyfile.maintenance:ro
      - caddy_rehearsal_data:/data
      - caddy_rehearsal_config:/config
volumes:
  caddy_rehearsal_data:
    labels: *isolated-owner
  caddy_rehearsal_config:
    labels: *isolated-owner
YAML
    deploy_check disposable-caddy "$app" "$proxy" normal > "$private/Caddyfile"
    deploy_check disposable-caddy "$app" "$proxy" maintenance > "$private/Caddyfile.maintenance"
    cat > "$site" <<SITE
SITE_KIND=disposable
SITE_SERVED_CHECKOUT=$root
SITE_IMAGE_PREFIX=$project
SITE_HOST=127.0.0.1
SITE_APP_URL=http://127.0.0.1:$app
SITE_PROXY_PORT=$proxy
SITE_SHIP_LOCK=$root/$private/ship.lock
SITE_COMPOSE_OVERRIDE=$root/$override
SITE_USB_MOUNT=$scratch
SITE_USB_DIR=backups
SITE_RETENTION_OUT=$root/$private
SITE_SIGN_IN_STATE_FILE=$root/$private/sign-in-state.json
SITE_SIGN_IN_REHEARSAL=true
SITE_F14_COUNT_LIMIT=120
SITE
    cat > "$private/env-init" <<ENV
COMPOSE_FILE=compose.yaml:compose.isolated.yaml:compose.pilot.yaml:$override
COMPOSE_PROFILES=pilot
SCOPESIGMA_ALLOWED_HOSTS=127.0.0.1
SCOPESIGMA_TRUSTED_PROXIES=127.0.0.1
SCOPESIGMA_SIGN_IN=unprotected-local
PILOT_DATABASE_URL=postgresql://\${APP_DB_USER}:\${APP_DB_PASSWORD}@127.0.0.1:$pg/\${POSTGRES_DB}
PURGE_DATABASE_URL=postgresql://\${PURGE_DB_USER}:\${PURGE_DB_PASSWORD}@127.0.0.1:$pg/\${POSTGRES_DB}
ENV
    deploy_check disposable-init-identity "$private/identity.json" "$root" "$project" "$scratch" "$pg"
    : > "$marker"
    load_site "$site"
    enter_served_checkout
    # Kept for teardown. It has isolated credentials, so keep it with the private site files.
    cp -- .env "$private/env-original"
    staged_env=$(mktemp .env.disposable.XXXXXX)
    # Preserve the original .env until all disposable settings are ready.
    awk -F= 'NR == FNR { keys[$1]; next } !($1 in keys)' "$private/env-init" .env > "$staged_env"
    cat "$private/env-init" >> "$staged_env"
    deploy_check snapshot "$staged_env" "$private/env-isolated"
    mv -fT -- "$staged_env" .env
    trap - EXIT
    printf 'Site file: %s\nScratch backups: %s\n' "$site" "$scratch"
    ;;
  bootstrap)
    [[ $# == 2 && $1 == --rev && $2 =~ ^[0-9a-f]{40}$ ]] || usage
    rev=$2
    load_site "$site"
    enter_served_checkout
    [[ $SITE_KIND == disposable && $(git rev-parse HEAD) == "$rev" ]] || die 'bootstrap requires the disposable HEAD'
    [[ $(read_env_mode .env) == unprotected-local && ! -e $SITE_SIGN_IN_STATE_FILE && ! -L $SITE_SIGN_IN_STATE_FILE ]] \
      || die 'bootstrap requires a fresh unprotected-local site without a sign-in latch'
    take_ship_lock 3600
    deploy_check env-update .env "$rev" "$(git show -s --format=%cI "$rev")" .env
    disposable_compose_ready || die 'unsafe disposable Compose configuration before bootstrap'
    for service in pilot operations main-migrate; do
      image_id "$(runtime_repository "$service"):candidate-${rev:0:7}" >/dev/null
    done
    for service in pilot operations main-migrate; do
      tag=dell
      if [[ $service == main-migrate ]]; then tag=latest; fi
      repo=$(runtime_repository "$service")
      docker image tag "$repo:candidate-${rev:0:7}" "$repo:$tag"
    done
    deploy_compose up -d --wait postgres
    site_mode_guard postgres
    deploy_compose run --rm --no-deps --pull never migrate
    deploy_compose build app
    deploy_compose --profile rehearsal up -d --no-deps mock-entra caddy
    deploy_compose up -d --wait --wait-timeout "$DEPLOY_WAIT_TIMEOUT" --no-build --pull never --no-deps pilot
    ;;
  destroy)
    [[ $# == 0 ]] || usage
    load_site "$site"
    enter_served_checkout allow-quarantine
    [[ $SITE_KIND == disposable && -f $private/env-original && ! -L $private/env-original ]] \
      || die 'expected an initialized disposable site'
    [[ $(deploy_check env-value "$private/env-original" COMPOSE_PROJECT_NAME) == "$project" ]] \
      || die 'original isolated settings have a different project name'
    take_ship_lock 3600
    # shellcheck source=scripts/lib/isolated-compose-ownership.sh
    source "$scripts/lib/isolated-compose-ownership.sh"
    owner_token=$(sed -n 's/^SCOPESIGMA_ISOLATED_OWNER_TOKEN=//p' "$compose_env")
    require_isolated_compose_owner "$root" "$project" "$owner_token"
    disposable_compose_ready "$compose_env" || die 'unsafe disposable Compose configuration for teardown'
    deploy_compose --profile rehearsal down --volumes --remove-orphans --rmi local
    images=$(docker images --format '{{.Repository}}:{{.Tag}}')
    while IFS= read -r image; do
      case ${image%:*} in
        "$project"-pilot|"$project"-operations|"$project"-migration|"$project"-app)
          docker rmi -- "$image" ;;
      esac
    done <<< "$images"
    original=$(mktemp .env.disposable.XXXXXX)
    cp -- "$private/env-original" "$original"
    mv -f -- "$original" .env
    for resource in 'ps -aq' 'network ls -q' 'volume ls -q'; do
      read -r -a words <<< "$resource"
      remaining=$(docker "${words[@]}" --filter "label=com.docker.compose.project=$project")
      [[ -z $remaining ]] || die "disposable project still has resources ($resource)"
    done
    rm -rf -- "$DEPLOY_COMPOSE_DIR"
    trap - EXIT
    rm -- "$marker"
    # Preserve private evidence and scratch copies for the operator.
    archived=$(mktemp -d "$root/reports/private/disposable-site-ended.XXXXXXXX")
    mv -- "$private" "$archived/site"
    printf 'Private site evidence: %s/site\nScratch backups: %s\n' "$archived" "$SITE_USB_MOUNT"
    ;;
  *) usage ;;
esac
