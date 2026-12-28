# Check other registrations, including claims that have not created Docker resources.
require_sole_isolated_compose_claim() {
  python3 -I -c '
import os
import pathlib
import re
import stat
import subprocess
import sys

def is_regular_file(path):
    try:
        return path.resolve(strict=True) == path and stat.S_ISREG(path.stat().st_mode)
    except FileNotFoundError:
        return False

def claims_project(path, project):
    if not is_regular_file(path):
        return False
    lines = path.read_bytes().splitlines()
    return b"# scopesigma-isolated-dev-env" in lines and b"COMPOSE_PROJECT_NAME=" + project.encode() in lines

def project_from_worktree(path):
    # Match the C-locale basename normalization in isolated-dev-env.sh.
    name = re.sub(rb"[^a-z0-9]+", b"-", os.fsencode(path.name).lower()).strip(b"-")
    return b"scopesigma-dev-" + name

root = pathlib.Path(sys.argv[1]).resolve(strict=True)
project = sys.argv[2]
try:
    entries = subprocess.check_output(["git", "worktree", "list", "--porcelain", "-z"], cwd=root)
except subprocess.CalledProcessError:
    sys.exit(f"Error: Cannot list registered worktrees for project {project}.")
for entry in entries.split(b"\0"):
    if not entry.startswith(b"worktree "):
        continue
    registered = pathlib.Path(os.fsdecode(entry[len(b"worktree "):]))
    try:
        worktree = registered.resolve(strict=True)
    except (FileNotFoundError, NotADirectoryError):
        worktree = None
    if worktree == root:
        continue
    if worktree is not None and worktree.is_dir():
        settings = [worktree / ".env"]
        if is_regular_file(worktree / ".scopesigma-disposable-site"):
            # Quarantine can replace .env while the disposable project still owns its data.
            site = worktree / "reports/private/disposable-site"
            settings.extend([site / "env-isolated", site / "env-original"])
        if any(claims_project(path, project) for path in settings):
            sys.exit(f"Error: Project {project} is also claimed by registered worktree: {str(worktree)!r}")
    if project.encode() in (project_from_worktree(registered), project_from_worktree(worktree or registered)):
        sys.exit(
            f"Error: Project {project} also matches registered worktree: {str(registered)!r}. "
            "Run git worktree repair <moved-path> for a moved checkout or "
            "git worktree prune --expire now after confirming the missing worktrees were deleted, then retry."
        )
' "$1" "$2"
}

require_local_isolated_docker_endpoint() {
  local endpoint
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}') || return 1
  case "$endpoint" in
    unix://*|npipe:////./pipe/*) ;;
    *) printf 'Error: Cannot verify %s on a remote Docker endpoint.\n' "$1" >&2; return 1 ;;
  esac
}

# Callers verify the project name and any existing marked .env first.
require_isolated_compose_owner() {
  local root=$1 project=$2 owner_token=$3 adopt_path=${4:-} require_token=${5:-false} init_mode=${6:-}
  local filter="label=com.docker.compose.project=$project" containers volumes networks path_proof
  [[ -z "$owner_token" || "$owner_token" =~ ^[a-f0-9]{64}$ ]] || {
    printf 'Error: Invalid isolated Compose owner token.\n' >&2
    return 1
  }
  containers=$(docker ps -a --filter "$filter" \
    --format '[{{json (.Label "scopesigma.isolated.owner")}},{{json (.Label "com.docker.compose.project.working_dir")}}]') || {
    printf 'Error: Cannot inspect containers for project %s.\n' "$project" >&2
    return 1
  }
  volumes=$(docker volume ls --filter "$filter" --format '[{{json (.Label "scopesigma.isolated.owner")}},null]') || {
    printf 'Error: Cannot inspect volumes for project %s.\n' "$project" >&2
    return 1
  }
  networks=$(docker network ls --filter "$filter" --format '[{{json (.Label "scopesigma.isolated.owner")}},null]') || {
    printf 'Error: Cannot inspect networks for project %s.\n' "$project" >&2
    return 1
  }
  if [[ "$init_mode" == new ]]; then
    if [[ -n "$containers$volumes$networks" ]]; then
      printf 'Error: Compose project %s already exists. Choose a different worktree basename or clean up from the owning worktree.\n' "$project" >&2
      return 1
    fi
    require_sole_isolated_compose_claim "$root" "$project"
    return
  fi
  if [[ "$init_mode" == reuse && "$require_token" == false ]]; then
    require_sole_isolated_compose_claim "$root" "$project" || return 1
  fi
  if [[ "$require_token" == true && -z "$adopt_path" && -z "$containers$volumes$networks" ]]; then
    require_sole_isolated_compose_claim "$root" "$project" || return 1
    printf 'empty\n'
    return 0
  fi
  path_proof=$(printf '%s\n' "$containers" "$volumes" "$networks" | python3 -I -c '
import json
import pathlib
import sys

root = pathlib.Path(sys.argv[1]).resolve(strict=True)
project, owner_token, adopt_path, require_token, init_mode = sys.argv[2:]
resources = [json.loads(line) for line in sys.stdin if line.strip()]
if any(token and token != owner_token for token, _ in resources):
    sys.exit(f"Error: Project {project} contains a resource with a different owner token.")
if require_token == "true" and (not resources or any(not token for token, _ in resources)):
    sys.exit(f"Error: Project {project} requires matching owner tokens after a worktree rename.")

legacy_paths = [directory for token, directory in resources if not token and directory is not None]

def is_current_worktree(directory):
    path = pathlib.Path(directory)
    try:
        return path.is_absolute() and path.resolve(strict=True) == root
    except (FileNotFoundError, NotADirectoryError):
        return False

if adopt_path:
    old = pathlib.Path(adopt_path)
    if not old.is_absolute():
        sys.exit("Error: --adopt-vanished-path requires an absolute old path.")
    try:
        old.lstat()
    except FileNotFoundError:
        pass
    else:
        sys.exit(f"Error: Cannot adopt an existing path: {adopt_path!r}")
    if not legacy_paths or any(directory != adopt_path for directory in legacy_paths):
        sys.exit("Error: The old path must exactly match every legacy container worktree label.")
else:
    for directory in filter(None, legacy_paths):
        if not is_current_worktree(directory):
            sys.exit(f"Error: Project {project} has containers from another worktree: {directory}")
if init_mode == "reuse" and any(not token for token, _ in resources):
    if not any(directory and is_current_worktree(directory) for _, directory in resources):
        sys.exit(f"Error: Cannot verify that legacy resources of project {project} belong to this worktree without a local container path.")
    print("legacy")
' "$root" "$project" "$owner_token" "$adopt_path" "$require_token" "$init_mode") || return 1

  if [[ "$path_proof" == legacy ]]; then
    require_local_isolated_docker_endpoint 'legacy worktree paths' || return 1
    printf 'Warning: Project %s contains legacy resources. If docker compose up prompts to recreate a volume, answer no. Recreating the volume deletes its data.\n' "$project" >&2
  fi
  if [[ -n "$adopt_path" ]]; then
    require_local_isolated_docker_endpoint 'vanished worktree paths' || return 1
    require_sole_isolated_compose_claim "$root" "$project" || return 1
    printf 'Notice: Adopting legacy project %s at vanished path %q.\n' "$project" "$adopt_path" >&2
  fi
}
