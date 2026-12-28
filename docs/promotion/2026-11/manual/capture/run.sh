#!/usr/bin/env bash
# Run from this linked worktree; no live or remote app is accepted.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
# Clear every inherited Docker/Compose client setting by prefix (DOCKER_HOST, DOCKER_CONTEXT,
# DOCKER_CONFIG, DOCKER_TLS*, COMPOSE_* ...), as the README capture kit does, so Compose can
# only use the local default daemon and this worktree's isolated .env project.
while IFS= read -r name; do unset "$name"; done < <(compgen -e | grep -E '^(DOCKER_|COMPOSE_)' || true)
unset SCOPESIGMA_PORT SCOPESIGMA_UID SCOPESIGMA_GID SCOPESIGMA_OPERATIONS_IMAGE
scripts/isolated-dev-env.sh check
KIT=docs/promotion/2026-11/manual/capture
WORK=reports/private/manual-capture
mkdir -p "$WORK"
export SOURCE_REVISION="$(git rev-parse HEAD)"
export CAPTURE_DATE="$(date -u +%F)"
docker compose up -d --build --wait app
docker compose --profile tools build quality
docker compose exec -T app pnpm exec tsx "$KIT/seed.ts" --synthetic | tee "$WORK/seed.json"
# Check the reuse path too: baseline counts and exact totals must still hold.
docker compose exec -T app pnpm exec tsx "$KIT/seed.ts" --synthetic --check > "$WORK/seed-check.json"
docker compose --profile tools run --rm --no-deps \
  -e SOURCE_REVISION -e CAPTURE_DATE \
  -v "$PWD/$KIT:/kit:ro" \
  -v "$PWD/docs/promotion/2026-11/manual/img:/images" \
  -v "$PWD/$WORK:/work" quality node /kit/capture.cjs
# Project manager manual frames (#1009): the second synthetic project, then its capture.
docker compose exec -T app pnpm exec tsx "$KIT/seed-pm.ts" --synthetic | tee "$WORK/seed-pm.json"
docker compose exec -T app pnpm exec tsx "$KIT/seed-pm.ts" --synthetic --check > "$WORK/seed-pm-check.json"
docker compose --profile tools run --rm --no-deps \
  -e SOURCE_REVISION -e CAPTURE_DATE \
  -v "$PWD/$KIT:/kit:ro" \
  -v "$PWD/docs/promotion/2026-11/manual/img:/images" \
  -v "$PWD/$WORK:/work" quality node /kit/pm-capture.cjs
docker compose --profile tools run --rm --no-deps \
  -e NODE_PATH=/app/node_modules/.pnpm/node_modules \
  -v "$PWD/docs/promotion/2026-11:/material" \
  quality node /material/tools/build.cjs /material/manual/quick-start.html | tee "$WORK/build.log"
grep -Fq 'quick-start: 11 page(s), PDF 11 page(s)' "$WORK/build.log"
grep -Fq 'layout: ok' "$WORK/build.log"
if grep -Eq 'ISSUES:|pageerror:' "$WORK/build.log"; then
  echo 'Manual layout or browser errors; inspect the build log.' >&2
  exit 1
fi
