#!/usr/bin/env bash
# Refresh README images using only this linked worktree's isolated synthetic app.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
case "${1:-}" in ''|--reset) ;; *) echo 'Usage: run.sh [--reset]' >&2; exit 2 ;; esac
[[ $# -le 1 ]] || { echo 'Usage: run.sh [--reset]' >&2; exit 2; }
# Clear every inherited Docker/Compose client setting by prefix (DOCKER_HOST, DOCKER_CONTEXT,
# DOCKER_CONFIG, DOCKER_TLS*, COMPOSE_* ...), so only the local default daemon and this
# worktree's pinned configuration below can be used.
while IFS= read -r name; do unset "$name"; done < <(compgen -e | grep -E '^(DOCKER_|COMPOSE_)' || true)
unset SCOPESIGMA_PORT SCOPESIGMA_UID SCOPESIGMA_GID SCOPESIGMA_OPERATIONS_IMAGE
scripts/isolated-dev-env.sh check
if [[ ${1:-} == --reset ]]; then
  scripts/isolated-dev-env.sh destroy --keep-build-cache
  scripts/isolated-dev-env.sh check
fi
# Pin every Compose call to this worktree's validated .env, project and files (as scripts/gate.sh
# does), so no inherited setting can redirect a build, seed or capture to another project.
root=$PWD
project=$(awk 'index($0, "COMPOSE_PROJECT_NAME=") == 1 { print substr($0, 22) }' .env)
[[ $project == scopesigma-dev-* ]] || { echo "Refusing Compose project '$project'" >&2; exit 1; }
compose=(docker compose --project-directory "$root" --env-file "$root/.env" --project-name "$project"
  -f "$root/compose.yaml" -f "$root/compose.isolated.yaml")
effective=$("${compose[@]}" config --format json | python3 -c 'import json, sys; print(json.load(sys.stdin)["name"])')
[[ $effective == "$project" ]] || { echo "Effective Compose project is '$effective', not '$project'" >&2; exit 1; }
SRC=docs/assets/readme/capture
DEST=docs/assets/readme
WORK=reports/private/readme-capture
export PRODUCT_NAME="${PRODUCT_NAME:-ScopeΣ}"
export THEMES="${THEMES:-light dark}"
export SOURCE_REVISION="${SOURCE_REVISION:-$(git rev-parse HEAD)}"
export CAPTURE_DATE="${CAPTURE_DATE:-$(date -u +%F)}"
mkdir -p "$WORK/assets"
cp "$SRC/capture.cjs" "$WORK/capture.cjs"
run() {
  "${compose[@]}" --profile tools run --rm --no-deps \
    -e PRODUCT_NAME -e THEMES -e SOURCE_REVISION -e CAPTURE_DATE \
    -v "$PWD/$WORK:/work" quality node /work/capture.cjs "$@"
}
"${compose[@]}" up -d --build --wait app
# GET includes hidden projects. Fail closed on malformed replies or unknown codes,
# before any seed is allowed to write. Never send a local browser name or HTTP write.
"${compose[@]}" exec -T app node -e 'fetch("http://127.0.0.1:3000/api/projects").then(async r=>{if(!r.ok)throw Error(`projects HTTP ${r.status}`);console.log(JSON.stringify(await r.json()))}).catch(e=>{console.error(e);process.exit(1)})' > "$WORK/projects.json"
run --check-projects /work/projects.json
for seed in scope:demo scope:review-demo scope:delta-demo; do
  "${compose[@]}" exec -T app pnpm "$seed" --synthetic
done
rm -f "$WORK/assets/"*.png "$WORK/assets/manifest.json"
run
# Publish only after a complete capture; remove old themes/optional shots as well.
rm -f "$DEST/"*.png
cp "$WORK/assets/"*.png "$WORK/assets/manifest.json" "$DEST/"
# Check the copied files, naming each failure. PNG is intentionally the only format.
failed=0
for file in "$DEST/"*.png; do
  bytes=$(stat -c %s "$file")
  printf '%s: %s bytes\n' "$file" "$bytes"
  if (( bytes >= 512000 )); then
    printf 'PNG exceeds limit (must be <512000 bytes): %s\n' "$file" >&2
    failed=1
  fi
done
exit "$failed"
