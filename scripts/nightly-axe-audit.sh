#!/usr/bin/env bash
# Full read-only axe ledger for the nightly gate. Caller holds the host gate lock.
set -euo pipefail
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
[[ $# == 1 ]] || fail 'Usage: nightly-axe-audit.sh <absolute evidence directory>'
evidence=$1
[[ "$evidence" == /* ]] || fail 'Evidence directory must be absolute.'
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd -- "$root"
# Fail safe on the Compose target: inherited settings would override the worktree's .env,
# so refuse them instead of unsetting them (the guide tells agents to unset them).
for name in COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES SCOPESIGMA_PORT SCOPESIGMA_UID \
  SCOPESIGMA_GID SCOPESIGMA_OPERATIONS_IMAGE DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG; do
  [[ -z "${!name+set}" ]] || fail "Unset the inherited $name before running the audit (docs/operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md)."
done
[[ -f .env && ! -L .env ]] && grep -Fxq -- '# scopesigma-isolated-dev-env' .env ||
  fail 'No isolated-environment .env here; run scripts/isolated-dev-env.sh init in the task worktree.'
# The isolated environment's own guard: linked worktree, not the main or served checkout,
# and a .env naming exactly this worktree's project, files, profiles and operations image.
scripts/isolated-dev-env.sh check > /dev/null || fail 'scripts/isolated-dev-env.sh check failed; refusing to run the audit.'
project=$(awk 'index($0, "COMPOSE_PROJECT_NAME=") == 1 { print substr($0, 22) }' .env)
[[ "$project" == scopesigma-dev-* ]] || fail "Refusing Compose project '$project'; isolated projects start with scopesigma-dev-."
# Pin project and files on every call, and confirm the effective project before any mutation.
compose=(docker compose --project-directory "$root" --env-file "$root/.env" --project-name "$project"
  -f "$root/compose.yaml" -f "$root/compose.isolated.yaml")
effective=$("${compose[@]}" config --format json | python3 -c 'import json, sys; print(json.load(sys.stdin)["name"])') ||
  fail 'Cannot read the effective Compose configuration.'
[[ "$effective" == "$project" ]] || fail "The effective Compose project is '$effective', not '$project'."

mkdir -p -- "$evidence"
container="$project-nightly-axe-$$"
cleanup() { docker rm -f "$container" > /dev/null 2>&1 || true; }
trap cleanup EXIT
started=$SECONDS
status=0
# Do not inherit focused-screen or before-only options: nightly always scans every
# screen at every width/theme and fails on serious/critical violations.
"${compose[@]}" --profile tools run --build --name "$container" \
  -e A2_AUDIT=nightly -e A2_AUDIT_SCREENS= \
  -e A2_AUDIT_DIR=reports/private/nightly-axe \
  -e GATE_BROWSER_RESULT=/app/reports/private/nightly-axe/playwright.json \
  -e BROWSER_EVIDENCE_DIR=reports/private/nightly-axe/browser \
  quality sh -c 'unset A2_AUDIT_SCREENS; pnpm build && pnpm exec playwright test --config config/playwright.config.ts axe- --project chromium --workers 1 --retries 0' || status=$?
# Copy before removing the container, on failure too. Missing evidence is red.
docker cp "$container:/app/reports/private/nightly-axe/." "$evidence/" || status=1
printf 'Full axe audit wall time: %s s; exit: %s; evidence: %s\n' "$((SECONDS - started))" "$status" "$evidence"
exit "$status"
