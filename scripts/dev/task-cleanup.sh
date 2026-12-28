#!/usr/bin/env bash
# Remove merged task branches/worktrees; retain unsafe candidates for their owner.
set -euo pipefail
usage() { printf 'Usage: %s [--dry-run] [--remote] [--report <file>] (--sweep | <branch>...)\n' "$0"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
dry_run=false remote=false sweep=false report='' branches=() kept=() failures=0 removed=0 deleted=0 remote_deleted=0
while (( $# )); do
  case "$1" in
    --dry-run) dry_run=true ;;
    --remote) remote=true ;;
    --sweep) sweep=true ;;
    --report) (( $# >= 2 )) && [[ -n "$2" ]] || { usage >&2; exit 2; }; report=$2; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) usage >&2; exit 2 ;;
    *) branches+=("$1") ;;
  esac
  shift
done
if { $sweep && (( ${#branches[@]} )); } || { ! $sweep && (( ${#branches[@]} == 0 )); }; then usage >&2; exit 2; fi
# Resolve the target from the script, never from the caller's current directory.
caller_common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || fail 'current directory is not a Git repository'
caller_branch=$(git symbolic-ref --quiet --short HEAD || true)
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
source "$root/scripts/lib/served-checkout.sh"
common=$(git -C "$root" rev-parse --path-format=absolute --git-common-dir) || fail 'script is not in a Git repository'
[[ "$caller_common" == "$common" ]] || caller_branch=''
g() { git --git-dir="$common" "$@"; }
g fetch --prune origin || fail 'fetch failed; no cleanup attempted'
g rev-parse --verify 'refs/remotes/origin/main^{commit}' > /dev/null || fail 'origin/main is missing'
keep() { local line="KEEP $1: $2"; printf '%s\n' "$line"; kept+=("$line"); }
declare -A branch_worktree=() locked_worktree=() cleared=() merged_pr=() seen_local=()
# Merge evidence: merged PRs by "<head branch> <head commit>". Without it (gh missing or
# failing), local branches need a commit in their reflog and remote ones a cleaned local branch.
if pr_list=$(cd -- "$root" && gh pr list --state merged --limit 1000 --json headRefName,headRefOid --jq '.[] | .headRefName + " " + .headRefOid' 2>/dev/null); then
  while IFS=' ' read -r name oid; do [[ -z "$name" ]] || merged_pr["$name $oid"]=true; done <<< "$pr_list"
else
  printf 'Warning: merged pull requests could not be listed; only reflog and local evidence count\n' >&2
fi
main_worktree='' current_worktree='' detached_worktrees=() worktree_fields=()
mapfile -d '' -t worktree_fields < <(
  listing_status=0
  g worktree list --porcelain -z || listing_status=$?
  printf '%s\0' "$listing_status"
)
[[ "${worktree_fields[-1]}" == 0 ]] || fail 'could not list worktrees'
unset 'worktree_fields[-1]'
for field in "${worktree_fields[@]}"; do
  case "$field" in
    'worktree '*) current_worktree=${field#worktree }; [[ -n "$main_worktree" ]] || main_worktree=$current_worktree ;;
    'branch refs/heads/'*) branch_worktree["${field#branch refs/heads/}"]=$current_worktree ;;
    detached) detached_worktrees+=("$current_worktree") ;;
    locked*) locked_worktree["$current_worktree"]=true ;;
  esac
done
root_branch=$(git -C "$root" symbolic-ref --quiet --short HEAD || true)
if $sweep; then
  branch_list=$(g for-each-ref --format='%(refname:strip=2)' refs/heads/) || fail 'could not list local branches'
  mapfile -t branches <<< "$branch_list"
fi
if $sweep; then for worktree in "${detached_worktrees[@]}"; do keep "$worktree" detached; done; fi
nightly_state=$(realpath -m -- "${NIGHTLY_STATE_DIR:-${HOME}/tmp/scopesigma-nightly}")
action() { if $dry_run; then printf 'DRY-RUN: %s\n' "$*"; else printf '%s\n' "$*"; fi; }
# Refuse symlink components: neither archived evidence nor an archive destination may
# redirect the copy outside its named path. Git's NUL output preserves unusual names.
no_symlinks() {
  local probe=$1
  while [[ "$probe" != / && "$probe" != . ]]; do
    [[ ! -L "$probe" ]] || return 1
    probe=$(dirname -- "$probe")
  done
}
# Scan without following symlinks (and check the parent directory). A partial/error listing is unsafe too; drain
# find completely before showing up to five paths so traversal failures cannot hide.
foreign_paths() {
  local source=$1 path separator='' listing_status listing_errors paths=()
  mapfile -d '' -t paths < <(
    listing_status=0
    exec 3>&1
    listing_errors=$(find -P "$source" \( ! -user "$(id -u)" -o \( -type d \( ! -readable -o ! -writable -o ! -executable \) \) \) -print0 2>&1 1>&3) || listing_status=$?
    if (( listing_status )) || [[ -n "$listing_errors" ]]; then
      printf '%s\0' "$source (find failed: ${listing_errors:-exit $listing_status})"
    fi
  )
  # Removing the worktree directory itself needs write and search access to its parent.
  local parent; parent=$(dirname -- "$source")
  [[ -w "$parent" && -x "$parent" ]] || paths=("$parent (parent not writable)" "${paths[@]}")
  (( ${#paths[@]} )) || return 1
  for path in "${paths[@]:0:5}"; do printf '%s%s' "$separator" "$path"; separator='; '; done
}
archive_evidence() {
  local source=$1 branch=$2 destination file target listing_status listing_errors
  local ignored=() evidence=()
  destination="${SCOPESIGMA_EVIDENCE_DIR:-$HOME/scopesigma-evidence}/${branch//\//-}"
  archive_reason='archive failed'
  mapfile -d '' -t ignored < <(
    listing_status=0
    exec 3>&1
    # Avoid enumerating large top-level caches; reports/private remains unrestricted.
    listing_errors=$(git -C "$source" ls-files --others --ignored --exclude-standard -z -- . \
      ':(top,exclude)node_modules' ':(top,exclude).pnpm-store' ':(top,exclude).next' 2>&1 1>&3) || listing_status=$?
    # Git can return success after skipping unreadable directories. Never remove
    # a worktree on a partial listing, even if the files it did list were copied.
    if [[ -n "$listing_errors" ]]; then printf '%s\n' "$listing_errors" >&2; listing_status=1; fi
    printf '%s\0' "$listing_status"
  )
  [[ "${ignored[-1]}" == 0 ]] || return 1
  unset 'ignored[-1]'
  for file in "${ignored[@]}"; do
    # Exclude generated disposable credentials in active and ended site evidence.
    case "$file" in
      reports/private/disposable-site/compose-run.*|reports/private/disposable-site-ended.*/site/compose-run.*) continue ;;
      reports/private/disposable-site*/*)
        case "${file##*/}" in
          env-target-keys.txt|env-source-keys.txt|env-values-keys.txt) ;;
          env-*) continue ;;
        esac
        ;;
    esac
    # Credentials are excluded at every depth, even under reports/private/.
    case "/$file" in */.env|*/.env.*|*/.env/*|*/.env.*/*) continue ;; esac
    if [[ "$file" != reports/private/* ]]; then
      case "/$file" in
        */node_modules|*/node_modules/*|*/.pnpm-store|*/.pnpm-store/*|*/.next|*/.next/*|*/out|*/out/*|*/.tmp|*/.tmp/*|*/.drizzle|*/.drizzle/*|*.tsbuildinfo|*/__pycache__|*/__pycache__/*|*/.stryker-tmp|*/.stryker-tmp/*|*/.recovery-worker*|*/.server-hooks|*/.server-hooks/*|*/.DS_Store) continue ;;
      esac
    fi
    evidence+=("$file")
  done
  (( ${#evidence[@]} )) || return 0
  no_symlinks "$destination" || return 1
  destination=$(realpath -m -- "$destination") || return 1
  [[ "$destination" != "$source" && "$destination" != "$source"/* ]] || return 1
  for file in "${evidence[@]}"; do
    target="$destination/$file"
    [[ -f "$source/$file" ]] && no_symlinks "$source/$file" && no_symlinks "$target" || return 1
    if [[ -e "$target" ]] && ! cmp -s -- "$source/$file" "$target"; then archive_reason='archive conflict'; return 1; fi
  done
  for file in "${evidence[@]}"; do
    target="$destination/$file"
    action "ARCHIVE $source/$file -> $target"
    if ! $dry_run; then
      mkdir -p -- "$(dirname -- "$target")" && cp -p -- "$source/$file" "$target" || return 1
    fi
  done
  if ! $dry_run; then
    for file in "${evidence[@]}"; do cmp -s -- "$source/$file" "$destination/$file" || return 1; done
  fi
}
for branch in "${branches[@]}"; do
  seen_local["$branch"]=true # a seen local branch that is not cleared below was kept
  if [[ "$branch" == main || "$branch" == HEAD ]]; then keep "$branch" 'protected branch'; continue; fi
  worktree=${branch_worktree[$branch]:-}
  if [[ -n "$worktree" ]] && { [[ "$worktree" == "$main_worktree" ]] || is_served_checkout "$worktree"; }; then
    keep "$branch" "protected worktree $worktree"; continue
  fi
  if [[ "$branch" == "$root_branch" || "$branch" == "$caller_branch" ]]; then keep "$branch" 'HEAD'; continue; fi
  if ! sha=$(g rev-parse --verify "refs/heads/$branch" 2>/dev/null); then keep "$branch" 'no local branch'; continue; fi
  if ! g merge-base --is-ancestor "$sha" refs/remotes/origin/main; then
    ahead=$(g rev-list --count "refs/remotes/origin/main..$sha")
    keep "$branch" "unmerged ($ahead commits ahead)"; continue
  fi
  if ! g reflog exists "refs/heads/$branch"; then
    if $sweep; then keep "$branch" 'no reflog'; continue; fi
  else
    # Own commits: a commit was made on the branch (reflog "commit…", "cherry-pick", "revert"),
    # or a merged PR has exactly this head. Creation, rename, fast-forward or reset alone is not.
    if ! reflog_messages=$(g reflog show --format='%gs' "refs/heads/$branch"); then keep "$branch" 'reflog unreadable'; failures=$((failures + 1)); continue; fi
    own=false
    [[ -z "${merged_pr["$branch $sha"]:-}" ]] || own=true
    while IFS= read -r entry; do
      if [[ "$entry" =~ ^(commit|cherry-pick|revert)(\ \([^\)]*\))?: ]]; then own=true; fi
    done <<< "$reflog_messages"
    if ! $own; then keep "$branch" 'no own commits'; continue; fi
  fi
  if [[ -n "$worktree" ]]; then
    if [[ -n "${locked_worktree[$worktree]:-}" ]]; then keep "$branch" "locked worktree $worktree"; continue; fi
    resolved_worktree=$(realpath -m -- "$worktree")
    if [[ "$resolved_worktree" == "$nightly_state" || "$resolved_worktree" == "$nightly_state"/* ]]; then keep "$branch" "nightly worktree $worktree"; continue; fi
    if [[ ! -d "$worktree" ]]; then
      if ! $dry_run && ! g worktree prune --expire now; then keep "$branch" 'worktree prune failed'; failures=$((failures + 1)); continue; fi
    else
      if ! status=$(git --no-optional-locks -C "$worktree" status --porcelain --untracked-files=all 2>&1); then keep "$branch" 'status failed'; failures=$((failures + 1)); continue; fi
      if [[ -n "$status" ]]; then keep "$branch" "dirty worktree $worktree"; continue; fi
      if paths=$(foreign_paths "$worktree"); then keep "$branch" "foreign-owned files: $paths"; continue; fi
      if [[ -e "$worktree/.env" || -L "$worktree/.env" ]]; then
        projects=()
        if [[ -f "$worktree/.env" && ! -L "$worktree/.env" ]] && grep -Fxq -- '# scopesigma-isolated-dev-env' "$worktree/.env"; then
          mapfile -t projects < <(sed -n 's/^COMPOSE_PROJECT_NAME=//p' "$worktree/.env")
        fi
        if (( ${#projects[@]} != 1 )) || [[ "${projects[0]:-}" != scopesigma-dev-?* || "${projects[0]:-}" == *[!a-zA-Z0-9_-]* ]]; then
          keep "$branch" 'unrecognised .env'; continue
        fi
        action "DESTROY compose ${projects[0]}"
        if ! $dry_run && ! (unset DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG && bash "$root/scripts/isolated-dev-env.sh" destroy --worktree "$worktree" --keep-build-cache); then
          keep "$branch" 'compose destroy failed'; failures=$((failures + 1)); continue
        fi
      elif command -v docker > /dev/null 2>&1; then
        if ! containers=$(env -u DOCKER_HOST -u DOCKER_CONTEXT docker ps -a --filter "label=com.docker.compose.project.working_dir=$worktree" --format '{{.ID}}'); then
          keep "$branch" 'container check failed'; failures=$((failures + 1)); continue
        fi
        if [[ -n "$containers" ]]; then keep "$branch" 'compose containers without .env'; continue; fi
      fi
      # Archive after destroy, so evidence written while the environment shuts down is kept.
      # A failed copy keeps the worktree (the disposable environment is already gone).
      if ! archive_evidence "$worktree" "$branch"; then keep "$branch" "$archive_reason"; failures=$((failures + 1)); continue; fi
      # Final pass right before removal: still clean, and every evidence file (including any
      # written meanwhile) is in the archive byte for byte; a changed file is a conflict.
      if ! status=$(git --no-optional-locks -C "$worktree" status --porcelain --untracked-files=all 2>&1) || [[ -n "$status" ]]; then
        keep "$branch" "worktree changed during cleanup $worktree"; failures=$((failures + 1)); continue
      fi
      if ! $dry_run && ! archive_evidence "$worktree" "$branch" > /dev/null; then keep "$branch" "$archive_reason"; failures=$((failures + 1)); continue; fi
      current_sha=$(g rev-parse --verify "refs/heads/$branch" 2>/dev/null || true)
      if [[ "$current_sha" != "$sha" ]] || ! g merge-base --is-ancestor "$sha" refs/remotes/origin/main; then
        keep "$branch" 'branch changed during cleanup'; failures=$((failures + 1)); continue
      fi
      if paths=$(foreign_paths "$worktree"); then keep "$branch" "foreign-owned files: $paths"; continue; fi
      action "REMOVE worktree $worktree (branch $branch)"
      if ! $dry_run && ! g worktree remove "$worktree"; then keep "$branch" 'worktree removal failed'; failures=$((failures + 1)); continue; fi
      removed=$((removed + 1))
    fi
  fi
  action="DELETE branch $branch $sha"
  if $dry_run; then printf 'DRY-RUN: %s\n' "$action"
  elif ! g merge-base --is-ancestor "$sha" refs/remotes/origin/main || ! g update-ref -d "refs/heads/$branch" "$sha"; then
    keep "$branch" 'branch deletion failed'; failures=$((failures + 1)); continue
  else printf '%s\n' "$action"; fi
  deleted=$((deleted + 1))
  cleared["$branch"]=$sha
done
if $remote; then
  remote_list=$(g for-each-ref --format='%(refname:strip=3) %(objectname)' refs/remotes/origin/) || fail 'could not list remote branches'
  # A remote branch needs a merged PR whose head is exactly this commit, or the same-named
  # local branch at this commit passed every local check above; a local KEEP keeps it too.
  # Being an ancestor of origin/main alone is not enough (a freshly pushed branch is one).
  while IFS=' ' read -r branch sha; do
    [[ -n "$branch" ]] || continue
    if ! $sweep; then
      selected=false
      for named in "${branches[@]}"; do if [[ "$named" == "$branch" ]]; then selected=true; break; fi; done
      $selected || continue
    fi
    if [[ "$branch" == main || "$branch" == HEAD ]]; then keep "origin/$branch" 'protected branch'; continue; fi
    if ! g merge-base --is-ancestor "$sha" refs/remotes/origin/main; then
      ahead=$(g rev-list --count "refs/remotes/origin/main..$sha")
      keep "origin/$branch" "unmerged ($ahead commits ahead)"; continue
    fi
    if [[ -n "${seen_local[$branch]:-}" && -z "${cleared[$branch]:-}" ]]; then keep "origin/$branch" 'local branch kept'; continue; fi
    if [[ -z "${merged_pr["$branch $sha"]:-}" && "${cleared[$branch]:-}" != "$sha" ]]; then
      keep "origin/$branch" 'no merge evidence (no merged PR at this commit, local branch not cleaned)'; continue
    fi
    action "DELETE remote origin/$branch $sha"
    if ! $dry_run && ! g push "--force-with-lease=refs/heads/$branch:$sha" origin ":refs/heads/$branch"; then
      keep "origin/$branch" 'remote deletion failed'; failures=$((failures + 1)); continue
    fi
    remote_deleted=$((remote_deleted + 1))
  done <<< "$remote_list"
fi
printf 'Summary: REMOVE %s, DELETE branch %s, DELETE remote %s, KEEP %s, failures %s\n' "$removed" "$deleted" "$remote_deleted" "${#kept[@]}" "$failures"
printf 'KEEP list (owner follow-up):\n'
if (( ${#kept[@]} )); then printf '%s\n' "${kept[@]}"; fi
if [[ -n "$report" ]]; then printf '%s\n' "${kept[@]}" > "$report"; fi
if (( failures )) || { ! $sweep && (( ${#kept[@]} )); }; then exit 1; fi
