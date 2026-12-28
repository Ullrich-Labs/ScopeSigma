#!/usr/bin/env bash
# D-116 pre-deploy PostgreSQL check (docs/11 "Pre-deploy PostgreSQL check and host upgrades"). Read-only.
# Run in the served checkout. Prints no configuration values or secrets. Exit 0 OK, 1 mismatch, 2 error.
(
  fail() { printf 'PRECHECK ERROR: %s\n' "$1"; exit 2; }
  DEPLOY_LIB_DIR=$(cd "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
  # shellcheck source=scripts/ops/deploy/lib.sh
  source "$DEPLOY_LIB_DIR/lib.sh"
  SITE_KIND=''
  if [[ -e .scopesigma-disposable-site || -L .scopesigma-disposable-site ]]; then SITE_KIND=disposable; fi
  ids=$(deploy_compose ps -q postgres) || fail 'docker compose ps failed (served checkout?)'
  [ "$(printf '%s\n' "$ids" | grep -c .)" -eq 1 ] || fail 'expected exactly one running postgres container'
  c=$ids
  [ "$(docker inspect -f '{{.State.Running}}' "$c")" = true ] || fail 'postgres is not running'
  out=$(deploy_compose config --hash postgres) || fail 'docker compose config --hash failed'
  want=$(printf '%s\n' "$out" | awk '$1 == "postgres" { print $2 }')
  have=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$c") || fail 'inspect label'
  image=$(deploy_compose config --images postgres) || fail 'docker compose config --images failed'
  tag=$(docker image inspect -f '{{.Id}}' "$image") || fail 'image inspect failed'
  run=$(docker inspect -f '{{.Image}}' "$c") || fail 'inspect image'
  started=$(docker inspect -f '{{.State.StartedAt}}' "$c") || fail 'inspect StartedAt'
  for v in "$want" "$have" "$tag" "$run" "$started"; do [ -n "$v" ] || fail 'empty value'; done
  printf 'postgres started %s\n' "$started"
  if [ "$want" = "$have" ] && [ "$tag" = "$run" ]; then echo 'PRECHECK OK'; exit 0; fi
  printf 'PRECHECK MISMATCH: hash %.12s vs %.12s, image %.19s vs %.19s\n' "$have" "$want" "$run" "$tag"
  exit 1
)
