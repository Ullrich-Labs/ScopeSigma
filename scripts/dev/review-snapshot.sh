#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'review-snapshot: %s\n' "$*" >&2
  exit 1
}

usage() {
  printf 'Usage: %s <rev> [--paths <path>...] -- <command> [args...]\n' "$0" >&2
  printf '       %s --worktree --paths <path>... -- <command> [args...]\n' "$0" >&2
  exit 2
}

valid_relative_path() {
  case "/$1/" in
    //|//*|/-*|*/../*) return 1 ;;
  esac
}

(( $# >= 3 )) || usage
revision=$1
shift
paths=()
if [[ $1 == --paths ]]; then
  shift
  while (( $# )) && [[ $1 != -- ]]; do
    paths+=("$1")
    shift
  done
  (( ${#paths[@]} )) || usage
fi
(( $# >= 2 )) && [[ $1 == -- ]] || usage
shift
[[ $revision != --worktree ]] || (( ${#paths[@]} )) || usage

command_file=''
if [[ $# == 3 && $1 == python3 && $2 == -B &&
      $3 =~ ^scripts/dev/[A-Za-z0-9._-]+-test\.py$ && $3 != *..* ]]; then
  command_file=$3
elif [[ $# == 1 && $1 =~ ^scripts/dev/[A-Za-z0-9._-]+-test\.sh$ && $1 != *..* ]]; then
  command_file=$1
elif [[ $# == 3 && $1 == bash && $2 == -n ]] && valid_relative_path "$3"; then
  command_file=$3
elif [[ $# != 3 || $1 != git || $2 != diff || $3 != --check ]]; then
  printf '%s\n' 'review-snapshot: allowed commands are python3 -B scripts/dev/<name>-test.py, scripts/dev/<name>-test.sh, git diff --check, and bash -n <relative path>.' >&2
  exit 2
fi

[[ $revision == --worktree || $revision != -* ]] || fail "invalid revision: $revision"
for path in "${paths[@]}"; do
  valid_relative_path "$path" || fail "invalid snapshot path: $path"
done

# Identify the caller's checkout even when invoked by absolute script path.
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR
root=$(git rev-parse --show-toplevel 2>/dev/null) || fail 'run from a linked Git worktree.'
# shellcheck source=scripts/lib/served-checkout.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/../lib/served-checkout.sh"
cd -P -- "$root"
root=$PWD
! is_served_checkout "$root" || fail 'refusing the served checkout.'
git_dir=$(git rev-parse --absolute-git-dir)
common_dir=$(git rev-parse --path-format=absolute --git-common-dir)
[[ ! $git_dir -ef $common_dir ]] || fail 'run from a linked Git worktree.'
if [[ $revision == --worktree ]]; then
  for index in "${!paths[@]}"; do
    path=${paths[index]}
    while [[ $path == */ ]]; do path=${path%/}; done
    case "/$path/" in
      */.git/*|*/node_modules/*)
        fail "invalid worktree path: ${paths[index]}"
        ;;
    esac
    # tar preserves symlinks. Refuse explicit paths through a symlink, which
    # could otherwise make it copy a file outside the selected worktree.
    parent=$path
    while [[ $parent == */* ]]; do
      parent=${parent%/*}
      [[ ! -L "$parent" ]] || fail "worktree path passes through a symlink: $path"
    done
    paths[index]=$path
  done
else
  revision=$(git rev-parse --verify --quiet --end-of-options "$revision") ||
    fail 'revision could not be resolved.'
fi

[[ ! -L .tmp ]] || fail 'refusing a symlink at .tmp (snapshot must stay inside the worktree).'
git check-ignore -q -- .tmp/ || fail '.tmp/ must be ignored by Git.'
mkdir -p -- .tmp
cd -P -- ./.tmp
[[ $PWD == "$root/.tmp" ]] || fail 'snapshot directory resolves outside the worktree.'

snapshot='' child='' launching=0 interrupted=0
cleanup() {
  trap '' INT TERM
  if [[ -n $child ]]; then
    kill -KILL -- "-$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  if [[ -n $snapshot ]]; then
    chmod -R u+w -- "$snapshot" || true
    rm -rf -- "$snapshot"
  fi
}

interrupt() {
  interrupted=$1
  # Record the directory or PID before the EXIT trap tries to clean it up.
  (( launching )) || exit "$interrupted"
}

trap cleanup EXIT
trap 'interrupt 130' INT
trap 'interrupt 143' TERM

launching=1
snapshot=$(trap '' INT TERM; mktemp -d ./review-snapshot.XXXXXXXX)
launching=0
(( interrupted == 0 )) || exit "$interrupted"
git -C "$root" check-ignore -q -- "$root/.tmp/${snapshot#./}/" ||
  fail 'snapshot directory must be ignored by Git.'

# A separate process group lets cancellation stop the active command and its
# children before removing their files. Asynchronous wait permits signal traps.
# Keep piped input, but avoid stopping the background task on terminal reads.
if [[ -t 0 ]]; then
  exec </dev/null
fi
set -m
run() {
  local status=0
  launching=1
  "$@" <&0 &
  child=$!
  launching=0
  (( interrupted == 0 )) || exit "$interrupted"
  wait -f "$child" || status=$?
  child=''
  return "$status"
}

archive_revision() {
  git -C "$root" --literal-pathspecs archive --format=tar "$revision" -- "${paths[@]}" |
    TAR_OPTIONS= tar -xf - -C "$snapshot"
}

archive_worktree() {
  TAR_OPTIONS= tar -C "$root" --exclude=.git --exclude=node_modules \
    --exclude="${snapshot#./}" -cf - -- "${paths[@]}" |
    TAR_OPTIONS= tar -xf - -C "$snapshot"
}

run_command() {
  cd -- "$snapshot" || return
  exec -- "$@"
}

if [[ $revision == --worktree ]]; then
  run archive_worktree
else
  run archive_revision
fi
symlink=$(find "$snapshot" -type l -printf x -quit) || fail 'could not inspect snapshot for symlinks.'
[[ -z $symlink ]] || fail 'snapshot contains a symlink.'
if [[ -n $command_file && ! -f $snapshot/$command_file ]]; then
  fail "command file is missing from the snapshot: $command_file"
fi
run run_command "$@"
