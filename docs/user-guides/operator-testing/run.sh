#!/usr/bin/env bash
# Rebuild the operator onboarding guide against this worktree's isolated app.
# Usage (from the worktree root, after scripts/isolated-dev-env.sh init/check):
#   docs/user-guides/operator-testing/run.sh [seed|capture|build|qa|all]
# Sources live here; generated output goes to reports/private/operator-testing/
# (gitignored). Captured screenshots are copied back here for review and commit.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
SRC=docs/user-guides/operator-testing
WORK=reports/private/operator-testing
step=${1:-all}
# Seed and capture stamp the current revision/date; build and qa reuse values recorded
# in screenshots/manifest.json so a later rebuild cannot restamp old screenshots.
if [ "$step" = seed ] || [ "$step" = capture ] || [ "$step" = all ] || [ ! -f "$SRC/screenshots/manifest.json" ]; then
  export SOURCE_REVISION="${SOURCE_REVISION:-$(git rev-parse HEAD)}"
  export CAPTURE_DATE="${CAPTURE_DATE:-$(date -u +%F)}"
else
  read -r SOURCE_REVISION CAPTURE_DATE < <(python3 -c 'import json,sys;m=json.load(open(sys.argv[1]));v={(e.get("sourceRevision"),e.get("captureDate")) for e in m.values()};sys.exit("screenshots have mixed provenance: %s"%sorted(v)) if len(v)!=1 else print(*v.pop())' "$SRC/screenshots/manifest.json")
  export SOURCE_REVISION CAPTURE_DATE
fi
unset COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES
# Refuse a missing/foreign project before any Docker step; build remains usable offline.
case "$step" in seed|capture|qa|all) scripts/isolated-dev-env.sh check ;; esac
run() { docker compose --profile tools run --rm --no-deps -e SOURCE_REVISION -e CAPTURE_DATE -v "$PWD/$WORK:/work" quality "$@"; }
prepare() {
  mkdir -p "$WORK/screenshots" "$WORK/evidence"
  cp "$SRC"/{content.py,build.py,template.html,capture.cjs,supplement.cjs,qa.cjs,README.txt} "$WORK/"
}
seed() {
  docker compose up -d --build --wait app
  docker compose exec -T app pnpm scope:editing-demo --synthetic
  docker compose exec -T app pnpm scope:review-demo --synthetic
  docker compose exec -T app pnpm scope:delta-demo --synthetic
}
capture() {
  prepare
  run node /work/capture.cjs
  run node /work/supplement.cjs
  mkdir -p "$SRC/screenshots"
  cp "$WORK"/screenshots/*.png "$WORK/screenshots/manifest.json" "$SRC/screenshots/"
}
build() {
  prepare
  rm -rf "$WORK/screenshots" && mkdir -p "$WORK/screenshots" && cp "$SRC"/screenshots/* "$WORK/screenshots/"
  python3 "$WORK/content.py"
  python3 "$WORK/build.py"
}
qa() { run node /work/qa.cjs; }
case "$step" in
  seed) seed ;; capture) capture ;; build) build ;; qa) qa ;;
  all) seed; capture; build; qa ;;
  *) echo "unknown step: $step" >&2; exit 2 ;;
esac
