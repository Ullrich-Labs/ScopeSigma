#!/usr/bin/env bash
# shellcheck disable=SC2015,SC2086 # verbatim D-118 docs block (word splitting of ID lists and A && B || C are intended)
# D-118 release-image retention (docs/11 "Release-image retention"), recorded from the docs block (#201).
# Keeps the live images, one dell-rollback-<rev> set (D-153) and the KEEP_PG postgres rollback tag; removes the rest.
# Run --dry-run first, check the listing, then --remove within 60 minutes: the removal run aborts unless it computes
# exactly the listing the preceding dry run saved. Holds the ship lock (a deploy run.sh already holds it: pass
# --lock-held). Site values: SITE_COMPOSE_OVERRIDE, SITE_RETENTION_OUT, SITE_SHIP_LOCK.
#
# Usage: scripts/ops/deploy/retention.sh --keep-rev <7-hex> --keep-pg <postgres:...-rollback-YYYYMMDD>
#          (--dry-run | --remove) [--no-prune-cache] [--lock-held]
set -euo pipefail
DEPLOY_LIB_DIR=$(cd "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ops/deploy/lib.sh
source "$DEPLOY_LIB_DIR/lib.sh"
USAGE='retention.sh --keep-rev <7-hex> --keep-pg <postgres:...-rollback-YYYYMMDD> (--dry-run | --remove) [--no-prune-cache] [--lock-held]'
KEEP_REVS='' KEEP_PG='' DRY_RUN='' PRUNE_CACHE=1 LOCK_HELD=0
while (($#)); do
  case $1 in
    --keep-rev) [[ $# -ge 2 ]] || usage; KEEP_REVS=$2; shift 2 ;;
    --keep-pg) [[ $# -ge 2 ]] || usage; KEEP_PG=$2; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --remove) DRY_RUN=0; shift ;;
    --no-prune-cache) PRUNE_CACHE=0; shift ;;
    --lock-held) LOCK_HELD=1; shift ;;
    *) echo "ABORT: unknown argument: $1"; exit 1 ;;
  esac
done
[[ $DRY_RUN == [01] ]] || { echo 'ABORT: pass --dry-run or --remove'; exit 1; }
load_site "$(site_file)"
if [[ $SITE_KIND == disposable ]]; then
  enter_served_checkout
  PRUNE_CACHE=0
fi
[[ -n $SITE_COMPOSE_OVERRIDE && -n $SITE_RETENTION_OUT ]] || { echo 'ABORT: SITE_COMPOSE_OVERRIDE and SITE_RETENTION_OUT are required'; exit 1; }
OUT=$SITE_RETENTION_OUT
take_ship_lock 7200 "$LOCK_HELD"
MIG=$DEPLOY_MIGRATE_REPO COMPOSE=$SITE_COMPOSE_OVERRIDE
MIG_PROJECT=$DEPLOY_IMAGE_PREFIX-main
if [[ $SITE_KIND == disposable ]]; then MIG_PROJECT=$DEPLOY_IMAGE_PREFIX; fi
MANIFEST="$OUT/scopesigma-rmi.dry.txt"
abort() { echo "ABORT: $*"; exit 1; }
sel() { grep "$@" || [[ $? == 1 ]]; }   # grep where "no match" is not an error
has() { local rc=0; grep -qxF -- "$1" <<<"$2" || rc=$?; (( rc <= 1 )) || abort 'grep failed'; return "$rc"; }
used() { local ids; ids="$(docker ps -aq)" || return 1; [[ -z $ids ]] || docker container inspect --format '{{.Image}}' $ids; }
[[ $PRUNE_CACHE == [01] ]] || abort 'PRUNE_CACHE must be 0 or 1'
[[ $DRY_RUN == 0 ]] || rm -f "$MANIFEST" || abort 'cannot reset the dry-run listing'   # a new dry run voids any older one
if [[ $SITE_KIND != disposable && $KEEP_PG == none ]]; then abort "bad KEEP_PG '$KEEP_PG'"; fi
read -ra REVS <<<"$KEEP_REVS"
[[ ${#REVS[@]} == 1 ]] || abort 'KEEP_REVS needs exactly one revision'
for r in "${REVS[@]}"; do
  [[ $r =~ ^[0-9a-f]{7}$ ]] || abort "bad revision '$r'"
  for repo in pilot operations main-migrate; do
    docker image inspect "$(runtime_repository "$repo"):dell-rollback-$r" >/dev/null || abort "missing $repo:dell-rollback-$r"
  done
done
docker image inspect "$MIG:latest" >/dev/null || abort "missing $MIG:latest"
PG_RE='^postgres:[A-Za-z0-9._-]+-rollback-[0-9]{8}$'
if [[ $SITE_KIND != disposable ]]; then
  [[ $KEEP_PG =~ $PG_RE ]] || abort "bad KEEP_PG '$KEEP_PG'"
  PG_KEEP_ID="$(docker image inspect --format '{{.Id}}' "$KEEP_PG")" || abort "missing $KEEP_PG"
elif [[ $KEEP_PG != none && ! $KEEP_PG =~ $PG_RE ]]; then
  abort "bad KEEP_PG '$KEEP_PG'"
fi
[[ -r $COMPOSE ]] || abort "cannot read $COMPOSE"
KEEP="dell-rollback-($(IFS='|'; echo "${REVS[*]}"))\$"
FILE_REFS="$(sel -ohE "($DEPLOY_IMAGE_PREFIX-[a-z-]+|postgres):[A-Za-z0-9._-]+" "$COMPOSE")" || abort "cannot read $COMPOSE"
RUN_REFS="$(docker ps --format '{{.Image}}')" || abort 'docker ps failed'
PROTECT="$FILE_REFS"$'\n'"$RUN_REFS"
USED="$(used)" || abort 'container list unreadable or changed; run again'   # images of every container, running or stopped
ALL="$(docker images --format '{{.Repository}}:{{.Tag}}')" || abort 'docker images failed'
RMI="$(sel -E "^$DEPLOY_IMAGE_PREFIX-(pilot|operations):(candidate-|dell-rollback-|dell-schema-)" <<<"$ALL" \
  | sel -vE "$KEEP" | sel -vxF -f <(echo "$PROTECT"))" || abort 'tag selection failed'
MIG_TAGS="$(sel -E "^$MIG:(candidate-|dell-rollback-|dell-schema-)" <<<"$ALL" | sel -vE "$KEEP" \
  | sel -vxF -f <(echo "$PROTECT"))" || abort 'tag selection failed'
for t in $MIG_TAGS; do
  id="$(docker image inspect --format '{{.Id}}' "$t")" || abort "cannot inspect $t"
  has "$id" "$USED" || RMI+=$'\n'"$t"
done
if [[ $SITE_KIND != disposable ]]; then
  PG_TAGS="$(sel -E "$PG_RE" <<<"$ALL" | sel -vxF -f <(echo "$PROTECT"))" || abort 'tag selection failed'
  for t in $PG_TAGS; do   # keep tags of the KEEP_PG image and of any image a container uses (the live one)
    id="$(docker image inspect --format '{{.Id}}' "$t")" || abort "cannot inspect $t"
    [[ $id == "$PG_KEEP_ID" ]] || has "$id" "$USED" || RMI+=$'\n'"$t"
  done
fi
MIG_IDS="$(docker images -aq --no-trunc --filter "label=com.docker.compose.project=$MIG_PROJECT" \
  --filter label=com.docker.compose.service=migrate | LC_ALL=C sort -u)" || abort 'docker images failed'
IDS=''
for id in $MIG_IDS; do
  n="$(docker image inspect --format '{{len .RepoTags}}' "$id")" || abort "cannot inspect $id"
  if [[ $n == 0 ]] && ! has "$id" "$USED"; then IDS+="$id"$'\n'; fi
done
TAGS_RM="$(sed '/^$/d' <<<"$RMI" | LC_ALL=C sort)" && IDS_RM="$(sed '/^$/d' <<<"$IDS" | LC_ALL=C sort)" || abort 'list formatting failed'
printf -- '--- tags to remove:\n%s\n--- untagged migrate images to remove:\n%s\n' "$TAGS_RM" "$IDS_RM" \
  > "$OUT/scopesigma-rmi.txt" || abort "cannot write $OUT"
cat "$OUT/scopesigma-rmi.txt"
if [[ $DRY_RUN != 0 ]]; then
  { cp "$OUT/scopesigma-rmi.txt" "$MANIFEST.tmp" && mv "$MANIFEST.tmp" "$MANIFEST"; } || abort 'cannot save the dry-run listing'
  echo 'DRY RUN: nothing removed'; exit 0
fi
[[ -n $(find "$MANIFEST" -mmin -60 2>/dev/null) ]] || abort 'no dry run in the last 60 minutes; dry-run again'
cmp -s "$OUT/scopesigma-rmi.txt" "$MANIFEST" || abort 'listing differs from the preceding dry run; dry-run again'
rm "$MANIFEST" || abort 'cannot consume the dry-run listing'   # each removal needs a fresh dry run
docker system df > "$OUT/scopesigma-df-before.txt" || abort 'docker system df failed'
for t in $TAGS_RM; do
  docker rmi "$t" || echo "NOTE: docker rmi refused $t (for example an image in use); record it"
done
USED="$(used)" || abort 'container list unreadable or changed; no untagged image removed; run again'
for id in $IDS_RM; do   # recheck each untagged image immediately before removing it
  n="$(docker image inspect --format '{{len .RepoTags}}' "$id")" || abort "cannot recheck $id; nothing further removed"
  if [[ $n == 0 ]] && ! has "$id" "$USED"; then
    docker rmi "$id" || echo "NOTE: docker rmi refused $id; record it"
  else echo "NOTE: kept $id (now tagged or used)"; fi
done
[[ $PRUNE_CACHE == 0 ]] || docker builder prune -f
docker system df > "$OUT/scopesigma-df-after.txt"
