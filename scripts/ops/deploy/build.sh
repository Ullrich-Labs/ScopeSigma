#!/usr/bin/env bash
# Build the three candidate images for a target revision from a clean `git archive` (D-080), under the ship lock.
# The target is fixed; origin/main may move meanwhile, but the target must stay an ancestor of it.
# Usage: scripts/ops/deploy/build.sh --rev <40-hex> --evidence <dir>
set -euo pipefail
DEPLOY_LIB_DIR=$(cd "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ops/deploy/lib.sh
source "$DEPLOY_LIB_DIR/lib.sh"
USAGE='build.sh --rev <40-hex> --evidence <dir>'
REV='' E=''
while (($#)); do
  case $1 in
    --rev) [[ $# -ge 2 ]] || usage; REV=$2; shift 2 ;;
    --evidence) [[ $# -ge 2 ]] || usage; E=$2; shift 2 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ $REV =~ ^[0-9a-f]{40}$ ]] || die '--rev needs a full 40-hex revision'
[[ $E == /* && -d $E ]] || die '--evidence needs an existing absolute directory'
S=${REV:0:7}
load_site "$(site_file)"
take_ship_lock 3600
enter_served_checkout
check_new_deploy_evidence
git status --porcelain > "$E/served-status-build.txt"; [[ ! -s $E/served-status-build.txt ]] || die 'served checkout is not clean'
git merge-base --is-ancestor "$REV" HEAD || die "target $S is not an ancestor of the served HEAD"
git diff --quiet "$REV" HEAD -- "${SERVED_RUNTIME_PATHS[@]}" || die 'served checkout differs from the target in runtime paths'
if [[ $SITE_KIND == disposable ]]; then
  git rev-parse HEAD > "$E/disposable-head.txt"
else
  git fetch -q origin
  git merge-base --is-ancestor "$REV" origin/main || die "target $S is not an ancestor of origin/main"
  git rev-parse origin/main > "$E/origin-main-at-build.txt"
fi
date -u +%FT%TZ > "$E/build-started.txt"
B=$E/build-src; rm -rf "$B"; mkdir "$B"
umask 022
git archive --format=tar -o "$E/build-src.tar" "$REV"
sha256sum "$E/build-src.tar" > "$E/archive-source.sha256"
tar -x -C "$B" -f "$E/build-src.tar"
cd "$B"
docker build --pull --progress=plain --target runtime -t "$DEPLOY_IMAGE_PREFIX-pilot:candidate-$S" . > "$E/build-runtime.log" 2>&1
docker build --pull --progress=plain --target operations -t "$DEPLOY_IMAGE_PREFIX-operations:candidate-$S" . > "$E/build-operations.log" 2>&1
docker build --pull --progress=plain --target migration -t "$DEPLOY_MIGRATE_REPO:candidate-$S" . > "$E/build-migration.log" 2>&1
date -u +%FT%TZ > "$E/build-finished.txt"
for img in pilot operations main-migrate; do
  docker image inspect --format "$img {{.Id}} {{.Size}}" "$(runtime_repository "$img"):candidate-$S"
done > "$E/candidate-images.txt"
cat "$E/candidate-images.txt"
echo BUILD PASS
