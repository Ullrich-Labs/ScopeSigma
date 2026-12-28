#!/usr/bin/env bash
set -euo pipefail
if (( $# > 1 )) || { (( $# == 1 )) && [[ "$1" != --down ]]; }; then
  echo 'Usage: scripts/deploy.sh [--down]' >&2
  exit 2
fi
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ -e .scopesigma-served-checkout || -L .scopesigma-served-checkout || -e .scopedelta-served-checkout || -L .scopedelta-served-checkout ]]; then
  echo 'REFUSED: this is a served checkout (served-checkout marker present). Deploy the live host only with scripts/ops/deploy/ (docs/11).' >&2
  exit 1
fi
compose=(-f compose.yaml -f compose.pilot.yaml -f compose.local.yaml --profile pilot)
printf -v logs_hint '(cd -- %q && docker compose %s logs pilot)' "$(pwd -P)" "${compose[*]}"

# Compose resolves exported variables and .env using the same files as every operation.
# Its JSON starts with the top-level name; reject an unknown layout rather than
# accidentally reading a nested service/volume name. No JSON runtime dependency.
name_pattern='^[[:space:]]*\{[[:space:]]*"name"[[:space:]]*:[[:space:]]*"([a-z0-9][a-z0-9_-]*)"[[:space:]]*[,}]'
if ! config=$(docker compose "${compose[@]}" config --format json) || [[ ! $config =~ $name_pattern ]]; then
  echo 'REFUSED: cannot determine the effective Compose project name.' >&2
  exit 1
fi
project_name=${BASH_REMATCH[1]}
if [[ "$project_name" == scopesigma-site* || "$project_name" == scopesigma-site* ]]; then
  echo 'REFUSED: reserved live Compose project name (scopesigma-site* or the pre-cutover scopesigma-site* rollback). Deploy the live host only with scripts/ops/deploy/ (docs/11).' >&2
  exit 1
fi

if [[ "${1:-}" == --down ]]; then
  echo 'Stopping local stack; keeping database volume.'
  docker compose "${compose[@]}" down
  exit 0
fi

echo 'Preparing backup directory.'
mkdir -p reports/private/backups
echo 'Building production runtime image.'
docker compose "${compose[@]}" build pilot
echo 'Starting PostgreSQL.'
docker compose "${compose[@]}" up -d postgres
echo 'Running migrations.'
docker compose "${compose[@]}" run --rm --build migrate
echo 'Starting local application.'
docker compose "${compose[@]}" up -d --no-deps --force-recreate pilot
echo 'Waiting up to 180 seconds for application health.'
container=$(docker compose "${compose[@]}" ps -q pilot)
if [[ -z "$container" ]]; then
  echo 'ERROR: no application container found.'
  echo "$logs_hint"
  exit 1
fi
deadline=$((SECONDS + 180))
healthy=false
while (( SECONDS < deadline )); do
  status=$(docker inspect --format '{{.State.Health.Status}}' "$container")
  if [[ "$status" == healthy ]]; then
    healthy=true
    break
  fi
  sleep 2
done
port=${PILOT_PORT:-3001}
if [[ "$healthy" != true ]]; then
  echo 'ERROR: application did not become healthy within 180 seconds.'
  echo "$logs_hint"
  echo "Open http://127.0.0.1:${port}"
  exit 1
fi
echo 'Application is healthy.'
echo "Open http://127.0.0.1:${port}"
