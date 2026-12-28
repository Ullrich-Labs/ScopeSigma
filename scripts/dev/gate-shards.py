#!/usr/bin/env python3
"""Host transport only. Evidence validation/combination lives in gate-shards.ts."""
import argparse
import json
import os
from pathlib import Path
import re
from runpy import run_path
import shlex
import signal
import subprocess
import sys
import tempfile
import time
import uuid


cleanup_budget = run_path(str(Path(__file__).resolve().parents[2] / 'config/gate/cleanup-budget.py'))['cleanup_budget']


def run(argv, **kwargs):
    return subprocess.run(argv, check=True, **kwargs)


class Cancelled(InterruptedError):
    pass


def wait_for(process, action, timeout, budget, check_cancel):
    deadline = None if timeout is None else time.monotonic() + timeout
    while True:
        check_cancel()
        remaining = budget.cancel_poll if deadline is None else deadline - time.monotonic()
        if remaining <= 0:
            raise subprocess.TimeoutExpired(action, timeout)
        # Keep the leader's PID reserved until cancellation can no longer
        # send a signal to its group, even if the leader has already exited.
        if exited_unreaped(process):
            check_cancel()
            return process.wait()
        time.sleep(min(remaining, budget.cancel_poll))


def exited_unreaped(process):
    return os.waitid(os.P_PID, process.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is not None


def kill_and_reap(process, budget):
    # An exited but unreaped leader still reserves its PID and PGID.
    if process.returncode is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait(timeout=budget.bounded_reap)


def git_output(args, budget, check_cancel):
    command = ['git', *args]
    with tempfile.TemporaryFile(mode='w+t') as stdout:
        check_cancel()
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=stdout, start_new_session=True)
        try:
            status = wait_for(process, 'Git preflight', None, budget, check_cancel)
        except (OSError, subprocess.SubprocessError):
            kill_and_reap(process, budget)
            raise
        if status:
            raise subprocess.CalledProcessError(status, command)
        stdout.seek(0)
        return stdout.read()


def cleanup_command(argv, timeout, budget, **kwargs):
    # subprocess.run(timeout=...) waits without a deadline after killing its
    # child. Keep the reap bounded too, even if the kernel cannot stop it yet.
    process = subprocess.Popen(argv, stdin=subprocess.DEVNULL, start_new_session=True, **kwargs)
    try:
        return subprocess.CompletedProcess(argv, process.wait(timeout=timeout))
    except subprocess.TimeoutExpired:
        kill_and_reap(process, budget)
        raise


def site_config(path):
    keys = {'REMOTE_SSH_ALIAS', 'REMOTE_CHECKOUT', 'REMOTE_WORKTREE_ROOT', 'REMOTE_LOCK', 'PRIMARY_LABEL', 'REMOTE_LABEL'}
    values = {}
    for line in Path(path).read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        key, sep, value = line.partition('=')
        if not sep or key not in keys or key in values or not value or re.search(r'[^a-zA-Z0-9_./:@+ -]', value):
            raise ValueError('Invalid or duplicate shard site key: ' + key)
        values[key] = value
    if set(values) != keys or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.@-]*', values['REMOTE_SSH_ALIAS']):
        raise ValueError('Missing site keys or invalid SSH alias')
    for key in ('REMOTE_CHECKOUT', 'REMOTE_WORKTREE_ROOT', 'REMOTE_LOCK'):
        if not values[key].startswith('/') or '..' in Path(values[key]).parts:
            raise ValueError('Remote paths must be absolute without parent traversal')
    return values


# The lock is outside this script: primary caller owns its device lock; ssh owns
# the remote lock for fetch, worktree, tests, evidence copy and teardown together.
REMOTE = r'''
set -euo pipefail
checkout=$1; parent=$2; head=$3; tree=$4; base=$5; lanes=$6; milestone=$7; check=$8; force=$9; control=${10}; lock=${11}; release=${12}; cleanup_timeout=${13}
worker_term_wait=${14}; group_kill=${15}; remote_teardown=${16}; sweep_timeout=${17}; sweep_limit=${18}
unset COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES SCOPESIGMA_PORT SCOPESIGMA_UID SCOPESIGMA_GID SCOPESIGMA_OPERATIONS_IMAGE SCOPESIGMA_ISOLATED_OWNER_TOKEN
[[ "${control##*/}" =~ ^scopesigma-gate-([0-9a-f]{32})\.pid$ ]] || exit 1
token=${BASH_REMATCH[1]}
worker=''; phase_pid=''
launching=0; interrupted=0

# The PID record doubles as the recovery marker. It binds a control basename
# to this checkout, worktree root and (once allocated) the private state inode.
read_record() {
  local identity marker recorded_checkout recorded_parent
  {
    IFS= read -r identity &&
    IFS= read -r marker &&
    IFS= read -r recorded_checkout &&
    IFS= read -r recorded_parent || return 1
    state_id=''
    IFS= read -r state_id || true
  } < "$1" || return 1
  [[ "$identity" =~ ^[1-9][0-9]*\ [0-9]+$ &&
     "$marker" == gate-shard-v1 && "$recorded_checkout" == "$checkout" &&
     "$recorded_parent" == "$parent" ]]
}
own_record() {
  [[ -f "$1" && ! -L "$1" && -O "$1" ]]
}
teardown() {
  local record=$1 lease="/proc/self/fd/$2" suffix state state_id
  [[ "$record" -ef "$lease" ]] && own_record "$record" || return 0
  # An empty record was interrupted before publication. There can be no
  # associated shard directory yet, and the caller holds the record lease.
  if [[ -s "$lease" ]]; then
    read_record "$lease" || return 1
    suffix=${record##*-}
    suffix=${suffix%.pid}
    state="${parent%/}/.scopesigma-gate-$suffix"
    teardown_state "$state" "$state/gate-$suffix" "$state_id" || return 1
  fi
  # Keep the marker through every worktree/Compose operation so a partial
  # teardown can be retried. A completed teardown is absent from the sweep.
  [[ ! "$record" -ef "$lease" ]] || rm -f -- "$record"
}
teardown_state() {
  local state=$1 worktree=$2 state_id=$3 registered
  local -a force
  [[ -e "$state" || -L "$state" ]] || return 0
  [[ -d "$state" && ! -L "$state" && -O "$state" ]] || return 1
  if [[ -z "$state_id" ]]; then
    # Preparation may have stopped between mkdir and the inode write.
    rmdir -- "$state"
    return
  fi
  [[ "$state_id" =~ ^[0-9]+:[0-9]+$ &&
     $(stat -c '%d:%i' -- "$state") == "$state_id" &&
     ! -L "$worktree" ]] || return 1
  # Git can register an interrupted add before it creates the .git file.
  # Drain the NUL-delimited listing and require Git to succeed before removal;
  # report the registration and its lock line (a record ends at an empty field).
  registered=$(git -C "$checkout" worktree list --porcelain -z | {
    found=0
    while IFS= read -r -d '' entry; do
      if [[ "$entry" == "worktree $worktree" ]]; then found=1; printf 'registered\n'
      elif (( found )) && [[ -z "$entry" ]]; then found=0
      elif (( found )) && [[ "$entry" == locked || "$entry" == 'locked '* ]]; then printf '%s\n' "$entry"
      fi
    done; }) || return 1
  if [[ -n "$registered" ]]; then
    # Only Git's own add-in-progress lock may be overridden. Any other lock
    # (for example an operator inspecting a retained worktree) is kept.
    force=(--force)
    case "$registered" in
      $'registered') ;;
      $'registered\nlocked initializing') force=(--force --force) ;;
      *) printf 'Retained peer shard worktree (locked): %s\n' "$worktree" >&2; return 1 ;;
    esac
    # Git accepts a missing checkout, but refuses an existing one without
    # its .git file. Before that file is created the directory is still empty.
    if [[ -d "$worktree" && ! -e "$worktree/.git" && ! -L "$worktree/.git" ]]; then
      rmdir -- "$worktree" || return 1
    fi
    if [[ ! -f "$state/project-destroyed" || -L "$state/project-destroyed" ]] &&
       [[ -e "$worktree/.env" || -L "$worktree/.env" ]]; then
      (cd "$worktree" && scripts/isolated-dev-env.sh destroy --keep-build-cache) || return 1
      (set -C; : > "$state/project-destroyed") || return 1
    fi
    # An interrupted worktree add can leave Git's initializing lock behind.
    git -C "$checkout" worktree remove "${force[@]}" "$worktree" || return 1
  fi
  # An unregistered partial add can leave an empty worktree directory.
  if [[ -d "$worktree" ]]; then rmdir -- "$worktree" || return 1; fi
  [[ ! -e "$worktree" ]] || return 1
  rm -rf -- "$state"
}
sweep() {
  local current=$1 limit=$2 entry candidate count=0 state_id lease=/proc/self/fd/7
  while IFS= read -r -d '' -u 6 entry; do
    candidate=${entry#* }
    [[ "$candidate" != "$current" && "${candidate##*/}" =~ ^scopesigma-gate-[0-9a-f]{32}\.pid$ ]] &&
      own_record "$candidate" || continue
    exec 7<"$candidate" || continue
    if ! flock -n 7; then
      if [[ ! -s "$lease" ]] || read_record "$lease"; then
        printf 'Retained peer shard state (lease held): %s\n' "$candidate" >&2
      fi
    elif [[ ! -s "$lease" ]] &&
         (( $(date +%s) - $(stat -c %Y -- "$candidate") < 60 )); then
      # A publisher (this or an older revision) may sit between creating the
      # record and taking its lease or writing its header; leave recent ones.
      printf 'Retained peer shard state (unpublished record is recent): %s\n' "$candidate" >&2
    elif [[ "$candidate" -ef "$lease" ]] && own_record "$candidate" &&
         { [[ ! -s "$lease" ]] || read_record "$lease"; }; then
      if (( count == limit )); then
        printf 'Peer shard sweep reached its %s-record limit\n' "$limit" >&2
        exec 7<&-
        break
      elif touch -m -- "$lease"; then
        # Requeue before attempting cleanup, including when it times out.
        count=$((count + 1))
        printf 'Sweeping stale peer shard state: %s\n' "$candidate" >&2
        if teardown "$candidate" 7; then
          printf 'Swept stale peer shard state: %s\n' "$candidate" >&2
        else
          printf 'Retained peer shard state (cleanup failed): %s\n' "$candidate" >&2
        fi
      else
        printf 'Retained peer shard state (could not update sweep order): %s\n' "$candidate" >&2
      fi
    fi
    exec 7<&-
  done 6< <(LC_ALL=C find "${current%/*}" -maxdepth 1 -type f -uid "$EUID" \
    -name 'scopesigma-gate-*.pid' -printf '%T@ %p\0' | LC_ALL=C sort -z -n)
}
# The enclosing background job owns the process group. On a deadline, kill
# the group before returning, including any Git or Compose descendants.
bounded_cleanup() {
  local seconds=$1 result=0
  shift
  timeout --foreground --signal=KILL "$seconds" bash -euo pipefail -c "$@" || result=$?
  if (( result == 124 || result == 137 )); then
    printf '%s exceeded the %s-second peer cleanup deadline\n' "$2" "$seconds" >&2
    kill -KILL -- "-$BASHPID"
  fi
  return "$result"
}
cleanup() {
  status=$?
  trap '' INT TERM HUP
  trap - EXIT
  if [[ "$control" -ef /proc/self/fd/8 ]]; then
    set -m
    bounded_cleanup "$remote_teardown" "
      $(declare -f read_record own_record teardown teardown_state)
      checkout=\$1; parent=\$2; flock -n 8 && teardown \"\$3\" 8
    " peer-teardown "$checkout" "$parent" "$control" 9>&- >&2 &
    local teardown_pid=$!
    set +m
    if ! wait "$teardown_pid"; then
      status=1
      exec 9>&-
      printf 'Remote teardown failed; retained recovery context: %s\n' "$control" >&2
    fi
  fi
  exit "$status"
}
group_running() {
  local group=$1 stat fields state parent pid_group
  kill -0 -- "-$group" 2>/dev/null || return 1
  # A dead descendant can stay in the group until its new parent reaps it.
  # Zombies have closed their descriptors and cannot use the worktree.
  for stat in /proc/[0-9]*/stat; do
    if IFS= read -r fields 2>/dev/null < "$stat"; then
      read -r state parent pid_group _ <<< "${fields##*) }"
      if [[ "$pid_group" == "$group" && "$state" != Z && "$state" != X ]]; then return 0; fi
    fi
  done
  return 1
}
terminate() {
  trap '' INT TERM HUP
  local pid=${worker:-$phase_pid} deadline
  if [[ -n "$pid" ]]; then
    kill -TERM -- -"$pid" 2>/dev/null || true
    deadline=$((SECONDS + worker_term_wait))
    while group_running "$pid" && (( SECONDS < deadline )); do sleep 0.1; done
    if group_running "$pid"; then
      kill -KILL -- -"$pid" 2>/dev/null || true
      deadline=$((SECONDS + group_kill))
      while group_running "$pid" && (( SECONDS < deadline )); do sleep 0.1; done
    fi
    if group_running "$pid"; then
      # Retain the worktree and project if the worker may still be using them.
      trap - EXIT
      exec 9>&-
      printf 'Remote process group %s survived KILL; retained recovery context: %s\n' "$pid" "$control" >&2
      exit 1
    fi
    wait "$pid" 2>/dev/null || true
  fi
  exit "$1"
}
on_signal() {
  interrupted=$1
  if (( ! launching )); then terminate "$interrupted"; fi
}
launch_complete() {
  set +m
  launching=0
  if (( interrupted )); then terminate "$interrupted"; fi
}
launch_begin() {
  launching=1
  set -m
}
prepare() {
  local state_id
  mkdir -p -- "$parent"
  mkdir -m 700 -- "$state"
  state_id=$(stat -c '%d:%i' -- "$state")
  printf '%s\n' "$state_id" >&8
  cat > "$bundle"
  git -C "$checkout" bundle unbundle "$bundle" >&2
  git -C "$checkout" worktree add --detach "$worktree" "$head" >&2
  cd "$worktree"
  [[ $(git rev-parse HEAD) == "$head" && $(git rev-parse 'HEAD^{tree}') == "$tree" && -z $(git status --porcelain) ]] || exit 42
  scripts/isolated-dev-env.sh init >&2
  if [[ "$check" == 1 ]]; then
    printf 'REMOTE CHECK PASS %s %s\n' "$head" "$tree" >&2
  fi
}
run_worker() {
  cd "$worktree" || exit 1
  local -a full=()
  [[ "$force" != 1 ]] || full=(--full)
  GATE_CLEANUP_TIMEOUT="$cleanup_timeout" GATE_SHARD_RELEASE_TAG="$release" GATE_LANES="$lanes" GATE_SHARD_WORKER=1 SOURCE_TREE="$tree" exec scripts/gate.sh --base "$base" "${full[@]}" --milestone "$milestone"
}
collect_evidence() {
  cd "$worktree"
  evidence=$(find reports/private/gate -mindepth 1 -maxdepth 1 -type d | sort | tail -1)
  [[ -n "$evidence" ]] || exit 1
  printf '%s\n' "$1" > "$evidence/transport-exit-code"
  tar -C "$evidence" -cf - .
}
trap cleanup EXIT
trap 'on_signal 130' INT
trap 'on_signal 143' TERM
trap 'on_signal 129' HUP
checkout=$(realpath -e -- "$checkout")
parent=$(realpath -m -- "$parent")
state="${parent%/}/.scopesigma-gate-$token"
worktree="$state/gate-$token"
bundle="$state/source.bundle"
# Publish the existing cancellation rendezvous before waiting for the device
# lock. Each phase inherits fd 8, including descendants of an exited owner.
read -r stat < "/proc/$$/stat"
read -ra fields <<< "${stat##*) }"
saved_umask=$(umask)
umask 077
set -C
while :; do
  exec 8>"$control"
  flock -x -w "$sweep_timeout" 8
  # The sweep may have leased and removed the empty file before we locked it.
  if [[ "$control" -ef /proc/self/fd/8 ]]; then break; fi
  exec 8>&-
done
set +C
umask "$saved_umask"
printf '%s %s\n%s\n%s\n%s\n' "$$" "${fields[19]}" gate-shard-v1 "$checkout" "$parent" >&8
exec 9>"$lock"
# Job control gives asynchronous phases their own groups before returning the
# PID. wait is interruptible; foreground external commands would defer traps.
printf 'GATE SHARD LOCK WAIT %s\n' "$token" >&2
launch_begin
flock -w 7200 9 &
phase_pid=$!
launch_complete
lock_status=0
wait "$phase_pid" || lock_status=$?
phase_pid=''
printf 'GATE SHARD LOCK DONE %s\n' "$token" >&2
(( lock_status == 0 )) || exit "$lock_status"
# Only the supervisor retains fd 9 once the lock has been acquired. Sweep
# before allocating this run's bundle or worktree state.
launch_begin
bounded_cleanup "$sweep_timeout" "
  $(declare -f read_record own_record teardown teardown_state sweep)
  checkout=\$1; parent=\$2; sweep \"\$3\" \"\$4\"
" peer-sweep "$checkout" "$parent" "$control" "$sweep_limit" 9>&- >&2 &
phase_pid=$!
launch_complete
wait "$phase_pid"
phase_pid=''
launch_begin
prepare 9>&- <&0 &
phase_pid=$!
launch_complete
wait "$phase_pid"
phase_pid=''
if [[ "$check" != 1 ]]; then
  set +e
  launch_begin
  run_worker 9>&- >&2 &
  worker=$!
  launch_complete
  wait "$worker"
  status=$?
  worker=''
  set -e
  launch_begin
  collect_evidence "$status" 9>&- &
  phase_pid=$!
  launch_complete
  wait "$phase_pid"
  phase_pid=''
fi
'''


CANCEL_REMOTE = r'''
import os
import re
import signal
import stat
import sys
import time


def read_identity(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or info.st_mode & (stat.S_IWGRP | stat.S_IWOTH)):
            raise ValueError('Unsafe shard control record')
        line, newline, _ = os.read(fd, 128).partition(b'\n')
    finally:
        os.close(fd)
    if not newline:
        return None
    identity = re.fullmatch(rb'([1-9][0-9]*) ([0-9]+)', line)
    if identity is None:
        raise ValueError('Invalid shard process identity')
    return int(identity[1]), identity[2]


def cancel(path, wait):
    deadline = time.monotonic() + wait
    while True:
        identity = read_identity(path)
        if identity is not None:
            break
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ValueError('Shard control record was not published before the deadline')
        time.sleep(min(0.1, remaining))
    pid, start = identity
    # Pin the target before checking its start time. TERM then goes to that
    # process, even if the numeric PID has been reused in the meantime.
    pidfd = os.pidfd_open(pid)
    try:
        with open(f'/proc/{pid}/stat', 'rb') as process:
            fields = process.read().rpartition(b')')[2].split()
        if len(fields) < 20 or fields[19] != start:
            raise ValueError('Shard process start time does not match the control record')
        signal.pidfd_send_signal(pidfd, signal.SIGTERM)
    finally:
        os.close(pidfd)


try:
    cancel(sys.argv[1], int(sys.argv[2]))
except (OSError, ValueError, OverflowError) as error:
    sys.exit(f'Cannot cancel peer shard: {error}')
sys.exit(0)
'''


def cleanup_workers(local, peer, cancel_remote, budget):
    """Independent bounded cleanup paths: a failed SSH cancel never strands local work."""
    errors = []
    def report(action, error):
        message = f'{action}: {error}'
        errors.append(message)
        try:
            print('Cleanup FAIL: ' + message, file=sys.stderr)
        except OSError:
            pass  # A closed log pipe must not interrupt cleanup.
    def wait(process, seconds, action):
        try:
            process.wait(timeout=seconds)
            return True
        except subprocess.TimeoutExpired:
            return False
        except OSError as error:
            report(action, error)
            return False
    def wait_for_exit(process, deadline):
        while True:
            try:
                if exited_unreaped(process):
                    return True
            except OSError as error:
                report('observe local worker', error)
                return False
            if time.monotonic() >= deadline:
                return False
            time.sleep(0.1)
    def send(process, sig, group=False):
        try:
            if group:
                os.killpg(process.pid, sig)
            elif sig == signal.SIGTERM:
                process.terminate()
            else:
                process.kill()
        except ProcessLookupError:
            pass
        except OSError as error:
            report('signal process', error)
    try:
        try:
            result = cancel_remote()
            if result.returncode != 0:
                report('remote cancellation', f'SSH exited {result.returncode}')
        except (OSError, subprocess.SubprocessError) as error:
            report('remote cancellation', error)
    finally:
        try:
            if local is not None:
                try:
                    # Only a group whose leader we still own may be signalled: once the
                    # leader was reaped earlier, its numeric PGID can be recycled.
                    if local.returncode is None:
                        # The unreaped (zombie) leader keeps its PID, and so the PGID,
                        # reserved until every group signal below has been sent.
                        send(local, signal.SIGTERM, group=True)
                        anchored = wait_for_exit(local, time.monotonic() + budget.worker_term_wait)
                        if not anchored:
                            report('local cleanup', 'worker required KILL; its pipeline session could not be verified')
                        if not anchored or group_members(local.pid):
                            # The leader and its same-group descendants share one KILL deadline.
                            send(local, signal.SIGKILL, group=True)
                            deadline = time.monotonic() + budget.local_group_kill
                            if not anchored:
                                anchored = wait_for_exit(local, deadline)
                                if not anchored:
                                    report('local cleanup', 'worker did not exit after KILL')
                            while group_members(local.pid) and time.monotonic() < deadline:
                                time.sleep(0.2)
                            if group_members(local.pid):
                                report('local cleanup', 'process group survived KILL')
                        if anchored:
                            wait(local, budget.local_reap, 'reap local worker')
                except Exception as error:
                    report('local cleanup', error)
        finally:
            # Keep SSH connected through remote teardown before escalating.
            try:
                if not wait(peer, budget.remote_cleanup_wait, 'reap SSH peer'):
                    send(peer, signal.SIGTERM)
                    if not wait(peer, budget.ssh_reap, 'reap terminated SSH peer'):
                        send(peer, signal.SIGKILL)
                        if not wait(peer, budget.ssh_reap, 'reap killed SSH peer'):
                            report('peer cleanup', 'SSH did not exit after KILL')
            except Exception as error:
                report('peer cleanup', error)
    return errors


def group_members(pgid):
    """Live (non-zombie) processes in a process group, from /proc (Linux hosts only)."""
    members = []
    for stat in Path('/proc').glob('[0-9]*/stat'):
        try:
            fields = stat.read_text().rpartition(')')[2].split()
        except OSError:
            continue  # exited while scanning
        if len(fields) > 2 and fields[0] != 'Z' and fields[2] == str(pgid):
            members.append(int(stat.parent.name))
    return members


def remove_combiners(root, project, container, budget, settle):
    # Match the stable name and the UUID-suffixed names from earlier runs.
    listing = [
        'docker', 'ps', '-aq', '--no-trunc',
        '--filter', f'name=^/{re.escape(container)}(-[0-9a-f]{{32}})?$',
        '--filter', f'label=com.docker.compose.project={project}',
        '--filter', f'label=com.docker.compose.project.working_dir={root}',
    ]
    # The daemon may still be creating the container after its client is gone.
    # During cancellation, require continuous absence after the last sighting.
    deadline = time.monotonic() + budget.combine_remove_window
    absent_since = None
    failure = None
    while (remaining := deadline - time.monotonic()) > 0:
        with tempfile.TemporaryFile(mode='w+t') as stdout:
            result = cleanup_command(listing, min(budget.container_remove, remaining), budget, stdout=stdout)
            stdout.seek(0)
            ids = stdout.read().splitlines()
        observed = time.monotonic()
        if result.returncode:
            failure = f'docker ps exited {result.returncode}'
            absent_since = None
        elif ids:
            absent_since = None
            for container_id in ids:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                with tempfile.TemporaryFile(mode='w+t') as stderr:
                    # Use the immutable ID so a name change cannot redirect removal.
                    result = cleanup_command(['docker', 'rm', '-f', container_id],
                                             min(budget.container_remove, remaining), budget,
                                             stdout=subprocess.DEVNULL, stderr=stderr)
                    stderr.seek(0)
                    diagnostic = stderr.read().strip()
                if result.returncode and f'No such container: {container_id}' not in diagnostic:
                    failure = diagnostic or f'docker rm exited {result.returncode}'
        else:
            failure = None
            if absent_since is None:
                absent_since = observed
            if observed - absent_since >= settle:
                return
        time.sleep(min(budget.combine_remove_poll, max(0, deadline - time.monotonic())))
    problem = failure or f'container absence did not settle within {budget.combine_remove_window}s'
    raise TimeoutError(problem)


def combine_evidence(evidence, budget, check_cancel):
    root = Path.cwd()
    projects = [line.partition('=')[2] for line in (root / '.env').read_text().splitlines() if line.startswith('COMPOSE_PROJECT_NAME=')]
    if len(projects) != 1 or not projects[0].startswith('scopesigma-dev-'):
        raise ValueError('Invalid isolated Compose project')
    project = projects[0]
    container = f'{project}-combine'
    command = [
        'docker', 'compose', '--project-directory', str(root), '--env-file', str(root / '.env'),
        '--project-name', project, '-f', str(root / 'compose.yaml'), '-f', str(root / 'compose.isolated.yaml'),
        '--profile', 'tools', 'run', '--rm', '--no-deps', '-T', '--name', container,
        '--user', f'{os.getuid()}:{os.getgid()}', '-e', 'HOME=/tmp', '-v', str(evidence) + ':/evidence',
        'quality', 'timeout', '--signal=KILL', str(budget.combine_run),
        'pnpm', 'exec', 'tsx', 'scripts/dev/combine-gate-shards.ts',
    ]
    check_cancel()
    # Recover containers published after a previous cancellation's settle window.
    remove_combiners(root, project, container, budget, settle=0)
    check_cancel()
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, start_new_session=True)
    try:
        return wait_for(process, 'shard evidence combiner', budget.combine_run, budget, check_cancel)
    except (OSError, subprocess.SubprocessError) as error:
        # Stop the CLI and its Compose plugin before removing the named container.
        # In particular, --rm alone cannot clean up a stalled Compose invocation.
        try:
            kill_and_reap(process, budget)
        except (OSError, subprocess.SubprocessError) as cleanup_error:
            print(f'Cleanup FAIL: combine process: {cleanup_error}', file=sys.stderr)
        finally:
            try:
                remove_combiners(root, project, container, budget, budget.combine_settle)
            except (OSError, subprocess.SubprocessError) as cleanup_error:
                print(f'Cleanup FAIL: could not remove {container}: {cleanup_error}', file=sys.stderr)
        print(f'Shard combination FAIL: {error}', file=sys.stderr)
        return 1


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', required=True)
    parser.add_argument('--evidence', required=True)
    parser.add_argument('--milestone', default='m7')
    parser.add_argument('--shard-plan', default='balanced')
    parser.add_argument('--check-remote', action='store_true')
    args = parser.parse_args()
    budget = cleanup_budget()
    cleanup_timeout = str(budget.cleanup_timeout)
    cancelled = False
    def interrupted(_signal, _frame):
        nonlocal cancelled
        cancelled = True
    def check_cancel():
        if cancelled:
            raise Cancelled('Sharded gate interrupted')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    for key in ('COMPOSE_PROJECT_NAME', 'COMPOSE_FILE', 'COMPOSE_PROFILES', 'SCOPESIGMA_PORT', 'SCOPESIGMA_UID', 'SCOPESIGMA_GID', 'SCOPESIGMA_OPERATIONS_IMAGE', 'SCOPESIGMA_ISOLATED_OWNER_TOKEN', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG'):
        if key in os.environ:
            raise ValueError('Unset inherited ' + key)
    site = site_config(os.environ.get('SCOPESIGMA_GATE_SHARDS_FILE', str(Path(os.environ.get('XDG_CONFIG_HOME', str(Path.home() / '.config'))) / 'scopesigma-gate/shards.env')))
    plans = json.loads((Path(__file__).resolve().parents[2] / 'config/gate/shards.json').read_text(encoding='utf-8'))
    plan = plans[args.shard_plan]
    lanes = [lane for shard in plan.values() for lane in shard]
    contract_path = Path(__file__).resolve().parents[2] / 'src/verification/gate-evidence.json'
    contract = json.loads(contract_path.read_text(encoding='utf-8'))
    contract_lanes = contract['lanes']
    fail_fast = next(lane for lane, role in contract_lanes.items() if role == 'failFast')
    if sorted(plan) != ['primary', 'remote'] or sorted(lanes) != sorted(contract_lanes) or fail_fast not in plan['primary']:
        raise ValueError('Invalid shard plan')
    test_step_lanes = {step['lane'] for step in contract['testSteps'].values()}
    if not any(test_step_lanes.issubset(shard) for shard in plan.values()):
        raise ValueError('Shard plan must assign unit and F-19 to the same worker')
    head = git_output(['rev-parse', 'HEAD'], budget, check_cancel).strip()
    if args.check_remote:
        head = git_output(['rev-parse', args.base + '^{commit}'], budget, check_cancel).strip()
    elif git_output(['status', '--porcelain'], budget, check_cancel):
        raise ValueError('Sharded verification requires a clean committed tree')
    tree = git_output(['rev-parse', head + '^{tree}'], budget, check_cancel).strip()
    evidence = Path(args.evidence).resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    remote = evidence / 'shards/remote'
    primary = evidence / 'shards/primary'
    remote.mkdir(parents=True, exist_ok=True)
    primary.mkdir(parents=True, exist_ok=True)
    # Full bundle avoids assuming any remote prerequisite or push. No refs changed.
    bundle = evidence / 'source.bundle'
    # Bundle needs a named ref, not a raw SHA. HEAD includes every ancestor used
    # by --check-remote; enforce that relation before transporting any objects.
    git_output(['merge-base', '--is-ancestor', head, 'HEAD'], budget, check_cancel)
    bundle_command = ['git', 'bundle', 'create', str(bundle), 'HEAD']
    check_cancel()
    bundle_process = subprocess.Popen(bundle_command, stdin=subprocess.DEVNULL, start_new_session=True)
    try:
        status = wait_for(bundle_process, 'source bundle creation', None, budget, check_cancel)
    except (OSError, subprocess.SubprocessError):
        try:
            kill_and_reap(bundle_process, budget)
        finally:
            bundle.unlink(missing_ok=True)
            bundle.with_suffix('.bundle.lock').unlink(missing_ok=True)
        raise
    if status:
        raise subprocess.CalledProcessError(status, bundle_command)
    control = '/tmp/scopesigma-gate-' + uuid.uuid4().hex + '.pid'
    command = [
        'setsid', '--wait', 'timeout', '--signal=TERM', f'--kill-after={budget.remote_cleanup_wait}', '21600',
        'bash', '-c', REMOTE, 'gate-shard', site['REMOTE_CHECKOUT'], site['REMOTE_WORKTREE_ROOT'],
        head, tree, args.base, ','.join(plan['remote']), args.milestone,
        '1' if args.check_remote else '0', os.environ.get('GATE_SHARD_FORCE_FULL', ''),
        control, site['REMOTE_LOCK'], os.environ.get('GATE_RELEASE_TAG', ''), cleanup_timeout,
        str(budget.worker_term_wait), str(budget.remote_group_kill), str(budget.remote_teardown),
        str(budget.remote_sweep), str(budget.remote_sweep_records),
    ]
    ssh = [os.environ.get('SCOPESIGMA_GATE_SSH', 'ssh'), '-o', 'BatchMode=yes', '-o', f'ConnectTimeout={budget.ssh_connect}', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', site['REMOTE_SSH_ALIAS'], shlex.join(command)]
    def cancel_remote():
        # A cancellation sent immediately after Popen can reach the peer before
        # the first SSH session has published its PID.
        cancel = shlex.join(['python3', '-c', CANCEL_REMOTE, control, str(budget.remote_control_wait)])
        return cleanup_command(ssh[:-1] + [cancel], budget.ssh_cancel, budget)
    local = peer = None
    cleanup_errors = []
    worker_timed_out = False
    local_worker_status = remote_worker_status = None
    started = time.time()
    queue_fd = os.environ.get('GATE_SHARD_QUEUE_FD')
    transport_log = remote / 'transport.log'
    token = Path(control).stem.removeprefix('scopesigma-gate-')
    lock_wait = f'GATE SHARD LOCK WAIT {token}\n'.encode()
    lock_done = f'GATE SHARD LOCK DONE {token}\n'.encode()
    with bundle.open('rb') as source, (evidence / 'remote.tar').open('wb') as output, transport_log.open('wb') as log, transport_log.open('rb') as events:
        def check_queue():
            nonlocal queue_fd
            check_cancel()
            while queue_fd is not None:
                offset = events.tell()
                line = events.readline()
                if not line.endswith(b'\n'):
                    # SSH may split a line across writes.
                    events.seek(offset)
                    break
                if line == lock_wait:
                    os.write(int(queue_fd), b'Q')
                elif line == lock_done:
                    os.write(int(queue_fd), b'R')
                    queue_fd = None

        local_status = 0
        try:
            # The signal handler records intent only. Both Popen calls return
            # their process handles before cancellation can enter cleanup.
            check_cancel()
            peer = subprocess.Popen(ssh, stdin=source, stdout=output, stderr=log, close_fds=True)
            if not args.check_remote:
                env = {**os.environ, 'GATE_CLEANUP_TIMEOUT': cleanup_timeout, 'GATE_SHARD_RELEASE_TAG': os.environ.get('GATE_RELEASE_TAG', ''), 'GATE_LANES': ','.join(plan['primary']), 'GATE_SHARD_WORKER': '1', 'GATE_EVIDENCE': str(primary), 'SOURCE_TREE': tree}
                local = subprocess.Popen(['scripts/gate.sh', '--base', args.base, '--milestone', args.milestone] + (['--full'] if os.environ.get('GATE_SHARD_FORCE_FULL') == '1' else []), env=env, start_new_session=True, close_fds=True)
                local_status = wait_for(local, 'local shard worker', 14400, budget, check_queue)
                local_worker_status = local_status
            if local_status == 124:
                worker_timed_out = True
                cleanup_errors = cleanup_workers(local, peer, cancel_remote, budget)
                remote_status = 1
            else:
                remote_status = wait_for(peer, 'SSH shard worker', 14400, budget, check_queue)
        except BaseException as error:
            try:
                print('Shard execution FAIL: ' + str(error), file=sys.stderr)
            except OSError:
                pass
            if peer is not None:
                cleanup_errors = cleanup_workers(local, peer, cancel_remote, budget)
            local_status = remote_status = 124 if isinstance(error, subprocess.TimeoutExpired) else 1
        finally:
            bundle.unlink(missing_ok=True)
    if not cancelled and not args.check_remote and (evidence / 'remote.tar').stat().st_size > 0:
        try:
            run(['tar', '-xf', str(evidence / 'remote.tar'), '-C', str(remote)], timeout=budget.evidence_copy)
            worker_status = int((remote / 'transport-exit-code').read_text())
            if remote_status == 0:
                remote_worker_status = remote_status = worker_status
                worker_timed_out |= worker_status == 124
        except (subprocess.SubprocessError, OSError, ValueError):
            remote_status = 1
    (evidence / 'remote.tar').unlink(missing_ok=True)
    if args.check_remote and remote_status == 0:
        marker = f'REMOTE CHECK PASS {head} {tree}'
        if marker not in (remote / 'transport.log').read_text(errors='replace').splitlines():
            remote_status = 1
    transport = {
        'primary': {'exitCode': local_status, 'workerExitCode': local_worker_status, 'host': site['PRIMARY_LABEL']},
        'remote': {'exitCode': remote_status, 'workerExitCode': remote_worker_status, 'host': site['REMOTE_LABEL']},
        'startedAt': started, 'finishedAt': time.time(), 'plan': plan, 'sourceTree': tree, 'cleanupErrors': cleanup_errors,
    }
    (evidence / 'transport.json').write_text(json.dumps(transport, indent=2) + '\n')
    if cancelled:
        return 1
    if args.check_remote:
        return 0 if remote_status == 0 else 1
    if worker_timed_out:
        return 124
    # Use the primary's built quality image, with no database startup required.
    result = combine_evidence(evidence, budget, check_cancel)
    return 0 if not cancelled and result == 0 and local_status == 0 and remote_status == 0 else 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print('Shard transport FAIL: ' + str(error), file=sys.stderr)
        sys.exit(1)
