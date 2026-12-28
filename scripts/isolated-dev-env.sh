#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

usage() {
  printf 'Usage: %s init [--force] [--port 3400-3499] | check | destroy [--worktree <path>] [--keep-build-cache] [--adopt-vanished-path <old-path>]\n' "$0"
}

command=${1:-}
[[ $# -eq 0 ]] || shift
script_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
root=$script_root
if [[ "$command" == destroy && "${1:-}" == --worktree ]]; then
  [[ $# -ge 2 && -n "$2" ]] || fail '--worktree requires a path.'
  root=$(CDPATH= cd -- "$2" && pwd -P) || fail 'Cannot enter the target worktree.'
  shift 2
fi
env_file="$root/.env"
marker='# scopesigma-isolated-dev-env'
cd -- "$root"

# Use checks from the checkout that supplied this script.
source "$script_root/scripts/lib/served-checkout.sh"
! is_served_checkout "$root" ||
  fail 'The live checkout cannot be used for isolated development.'
git_dir=$(git rev-parse --path-format=absolute --git-dir)
common_dir=$(git rev-parse --path-format=absolute --git-common-dir)
top_level=$(git rev-parse --show-toplevel)
if [[ -n "${MSYSTEM:-}" ]]; then
  top_level=$(cygpath -u "$top_level")
fi
git_dir=$(cd -- "$git_dir" && pwd -P) || fail 'Cannot resolve the target Git directory.'
common_dir=$(cd -- "$common_dir" && pwd -P) || fail 'Cannot resolve the target repository directory.'
[[ "$git_dir" != "$common_dir" ]] ||
  fail 'A linked Git worktree is required; refusing the main checkout.'
[[ "$top_level" == "$root" ]] ||
  fail 'Expected the root of a linked Git worktree.'
if [[ "$root" != "$script_root" ]]; then
  script_common_dir=$(git -C "$script_root" rev-parse --path-format=absolute --git-common-dir) ||
    fail 'Cannot identify the script checkout repository.'
  script_common_dir=$(cd -- "$script_common_dir" && pwd -P) ||
    fail 'Cannot resolve the script checkout repository.'
  [[ "$common_dir" == "$script_common_dir" ]] ||
    fail 'The target worktree must belong to the script checkout repository.'
fi
git check-ignore -q -- .env || fail "$env_file must be gitignored."

normalized_worktree_name() {
  basename -- "$1" | LC_ALL=C tr '[:upper:]' '[:lower:]' |
    LC_ALL=C sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//'
}

worktree_name=$(normalized_worktree_name "$root")
[[ -n "$worktree_name" ]] || fail 'Worktree basename has no usable project-name characters.'
project="scopesigma-dev-$worktree_name"
[[ "$project" != scopesigma-site* && "$project" != scopesigma-site* ]] || fail 'Reserved live project name.'
operations_image="$project-operations:local"
owner_token=''
require_token=false

valid_port() {
  [[ "$1" =~ ^34[0-9]{2}$ ]]
}

require_owned_env() {
  [[ -f "$env_file" && ! -L "$env_file" ]] || fail "$env_file must be a regular, non-symlink file."
  grep -Fxq -- "$marker" "$env_file" || fail "$env_file has no isolated-development marker."
}

# Read data only: never source a dotenv file as shell code. Duplicate keys fail
# the exact-value checks below because awk returns multiple lines.
env_value() {
  awk -v key="$1" 'index($0, key "=") == 1 { print substr($0, length(key) + 2) }' "$env_file"
}

load_owned_project() {
  local adoption_path=${1:-} recorded old_name
  require_owned_env
  owner_token=$(env_value SCOPESIGMA_ISOLATED_OWNER_TOKEN)
  [[ -z "$owner_token" || "$owner_token" =~ ^[a-f0-9]{64}$ ]] || fail 'Invalid isolated Compose owner token.'
  recorded=$(env_value COMPOSE_PROJECT_NAME)
  [[ "$recorded" =~ ^scopesigma-dev-[a-z0-9]+(-[a-z0-9]+)*$ ]] || fail 'Unexpected Compose project name.'
  if [[ "$recorded" != "$project" ]]; then
    if [[ -n "$adoption_path" ]]; then
      old_name=$(normalized_worktree_name "$adoption_path")
      [[ "$recorded" == "scopesigma-dev-$old_name" ]] || fail 'Unexpected Compose project name for the old path.'
    else
      # Without a token, destroy can only confirm an already empty project.
      [[ -n "$owner_token" || "$command" == destroy ]] || fail 'Unexpected Compose project name.'
      require_token=true
    fi
  fi
  project=$recorded
  operations_image="$project-operations:local"
}

port_available() {
  local candidate=$1 address line binding published first last
  while read -r address; do
    [[ "$address" != *":$candidate" && "$address" != *".$candidate" ]] || return 1
  done <<< "$listeners"
  while IFS= read -r line; do
    [[ "$line" == *"->"* ]] || continue
    local -a bindings
    IFS=',' read -r -a bindings <<< "$line"
    for binding in "${bindings[@]}"; do
      [[ "$binding" == *'->'* ]] || continue
      published=${binding%%->*}
      published=${published##*:}
      first=${published%%-*}
      last=${published##*-}
      [[ "$first" =~ ^[0-9]+$ && "$last" =~ ^[0-9]+$ ]] ||
        fail "Cannot interpret published port: $binding"
      if (( candidate >= 10#$first && candidate <= 10#$last )); then
        return 1
      fi
    done
  done <<< "$published_ports"
}

case "$command" in
  init)
    force=false
    port=''
    while (( $# )); do
      case "$1" in
        --force) force=true; shift ;;
        --port)
          [[ $# -ge 2 ]] || fail '--port requires a value.'
          port=$2
          valid_port "$port" || fail 'Port must be in 3400-3499.'
          shift 2
          ;;
        *) usage >&2; fail "Unknown init option: $1" ;;
      esac
    done

    init_mode=new
    if [[ -e "$env_file" || -L "$env_file" ]]; then
      "$force" || fail "$env_file already exists; only a marked file can be replaced with --force."
      load_owned_project
      init_mode=reuse
    fi
    command -v docker >/dev/null || fail 'Docker is required for read-only project and port checks.'
    # Check before creating mountpoints or replacing settings, even with --force.
    # shellcheck source=scripts/lib/isolated-compose-ownership.sh
    source "$script_root/scripts/lib/isolated-compose-ownership.sh"
    require_isolated_compose_owner "$root" "$project" "$owner_token" '' "$require_token" "$init_mode" >/dev/null
    if [[ -z "$owner_token" ]]; then
      owner_token=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
      [[ "$owner_token" =~ ^[a-f0-9]{64}$ ]] || fail 'Cannot generate an isolated Compose owner token.'
    fi
    case "$(uname -s)" in
      Darwin) listeners=$(netstat -an -p tcp | awk '$6 == "LISTEN" { print $4 }') ;;
      MINGW*|MSYS*) listeners=$(netstat -an -p tcp | awk '$1 == "TCP" && $3 ~ /:0$/ { print $2 }') ;;
      *) listeners=$(ss -ltnH | awk '{ print $4 }') ;;
    esac || fail 'Cannot inspect listening ports.'
    published_ports=$(docker ps --format '{{.Ports}}') || fail 'Cannot inspect container-published ports.'
    if [[ -n "$port" ]]; then
      port_available "$port" || fail "Port $port is listening or published by a container."
    else
      for candidate in {3400..3499}; do
        if port_available "$candidate"; then
          port=$candidate
          break
        fi
      done
      [[ -n "$port" ]] || fail 'No free port in 3400-3499.'
    fi

    uid=$(id -u)
    gid=$(id -g)
    # Short bind-mount syntax otherwise lets Docker create this directory as root.
    # Check each component before mkdir so no symlink can escape the worktree.
    for directory in "$root/reports" "$root/reports/private" "$root/reports/private/backups"; do
      [[ ! -L "$directory" ]] || fail "Refusing symlink in backup path: $directory"
      mkdir -p -- "$directory"
      [[ -d "$directory" && -w "$directory" ]] || fail "Backup directory is not writable: $directory"
    done
    # Nested volume mountpoints otherwise become root-owned in the bind-mounted worktree.
    for name in node_modules .next; do
      directory="$root/$name"
      [[ ! -L "$directory" ]] || fail "Refusing symlink in volume mountpoint: $directory"
      if [[ ! -e "$directory" ]]; then
        mkdir -- "$directory"
      fi
      [[ -d "$directory" ]] || fail "Volume mountpoint is not a directory: $directory"
      if [[ "$(uname -s)" == Darwin ]]; then
        owner=$(stat -f %u -- "$directory")
      else
        owner=$(stat -c %u -- "$directory")
      fi
      if [[ "$owner" != "$uid" ]]; then
        printf 'Warning: %s is not owned by current UID %s; host-side installs/builds may fail. Run docker compose down, then remove the empty directory with sudo rmdir -- %q or docker run --rm -v %q alpine rmdir /w/%s.\n' \
          "$directory" "$uid" "$directory" "$root:/w" "$name" >&2
      fi
    done
    # Create privately in this worktree, then publish without following .env symlinks.
    umask 077
    temporary_env=$(mktemp "$root/.env.isolated.XXXXXX")
    trap 'rm -f -- "$temporary_env"' EXIT
    {
      printf '%s\n' "$marker" \
        "COMPOSE_PROJECT_NAME=$project" \
        "SCOPESIGMA_ISOLATED_OWNER_TOKEN=$owner_token" \
        'COMPOSE_FILE=compose.yaml:compose.isolated.yaml' \
        'COMPOSE_PROFILES=' \
        "SCOPESIGMA_PORT=$port" \
        "SCOPESIGMA_UID=$uid" \
        "SCOPESIGMA_GID=$gid" \
        "SCOPESIGMA_OPERATIONS_IMAGE=$operations_image"
      # Preserve local-only credentials, hosts, actor and honest source defaults.
      # Keep the isolated selection and generated credentials authoritative.
      sed '/^SCOPESIGMA_PORT=/d; /^PURGE_DB_PASSWORD=/d; /^COMPOSE_FILE=/d; /^COMPOSE_PROJECT_NAME=/d; /^COMPOSE_PROFILES=/d; /^SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS=/d; /^SCOPESIGMA_ISOLATED_OWNER_TOKEN=/d' "$root/.env.example"
      printf 'PURGE_DB_PASSWORD=%s\n' "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
    } > "$temporary_env"
    chmod 600 "$temporary_env"
    if [[ "$init_mode" == reuse ]]; then
      require_owned_env
      python3 -I -c 'import os,sys; os.replace(*sys.argv[1:])' "$temporary_env" "$env_file"
    else
      # Hard-link creation fails rather than overwriting a concurrently created .env.
      python3 -I -c 'import os,sys; os.link(*sys.argv[1:])' "$temporary_env" "$env_file" || fail "$env_file already exists."
    fi
    printf 'Wrote %s (mode 600)\nProject: %s\nPort: %s (loopback)\nUID:GID: %s:%s\nOperations image: %s\n' \
      "$env_file" "$project" "$port" "$uid" "$gid" "$operations_image"
    printf 'Next: scripts/isolated-dev-env.sh check\n'
    ;;
  check)
    [[ $# -eq 0 ]] || fail 'check takes no options.'
    load_owned_project
    [[ "$(env_value COMPOSE_FILE)" == compose.yaml:compose.isolated.yaml ]] || fail 'Unexpected Compose files.'
    [[ "$(env_value COMPOSE_PROFILES)" == '' ]] || fail 'Compose profiles must be empty.'
    [[ "$(env_value SCOPESIGMA_OPERATIONS_IMAGE)" == "$operations_image" ]] || fail 'Unexpected operations image.'
    port=$(env_value SCOPESIGMA_PORT)
    valid_port "$port" || fail 'Port must be in 3400-3499.'
    printf 'Project: %s\nPort: %s (loopback)\n' "$project" "$port"
    # Ignore inherited Compose/interpolation overrides and pin both files and project.
    # These commands render configuration only; they never start or stop containers.
    docker_environment=(PATH="$PATH" HOME="${HOME:-/tmp}")
    if [[ -n "${MSYSTEM:-}" ]]; then
      docker_environment+=(SYSTEMROOT="${SYSTEMROOT:-}" USERPROFILE="${USERPROFILE:-}" APPDATA="${APPDATA:-}" LOCALAPPDATA="${LOCALAPPDATA:-}")
    fi
    for output in --services --volumes; do
      env -i "${docker_environment[@]}" docker compose \
        --project-directory "$root" --env-file "$env_file" \
        --project-name "$project" -f "$root/compose.yaml" -f "$root/compose.isolated.yaml" \
        config "$output"
    done
    ;;
  destroy)
    # D-093: remove this worktree's isolated project when its task ends. Only the
    # marked .env's own scopesigma-dev-<worktree> project is touched, never live.
    prune_cache=true
    adopt_path=''
    while (( $# )); do
      case "$1" in
        --keep-build-cache) prune_cache=false; shift ;;
        --adopt-vanished-path)
          [[ $# -ge 2 && -n "$2" && -z "$adopt_path" ]] || fail '--adopt-vanished-path requires one old path.'
          adopt_path=$2
          shift 2 ;;
        *) usage >&2; fail "Unknown destroy option: $1" ;;
      esac
    done
    load_owned_project "$adopt_path"
    command -v docker >/dev/null || fail 'Docker is required.'
    # Compose and the docker CLI must address the same (default) daemon.
    [[ -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" ]] || fail 'Unset DOCKER_HOST/DOCKER_CONTEXT before destroy.'
    [[ -z "${DOCKER_CONFIG:-}" ]] || fail 'Unset DOCKER_CONFIG before destroy.'
    compose() {
      env -i PATH="$PATH" HOME="${HOME:-/tmp}" docker compose \
        --project-directory "$root" --env-file "$env_file" \
        --project-name "$project" -f "$root/compose.yaml" -f "$root/compose.isolated.yaml" \
        --profile '*' "$@"
    }
    # shellcheck source=scripts/lib/isolated-compose-ownership.sh
    source "$script_root/scripts/lib/isolated-compose-ownership.sh"
    inventory=$(require_isolated_compose_owner "$root" "$project" "$owner_token" "$adopt_path" "$require_token")
    if [[ "$inventory" == empty ]]; then
      printf 'No containers, volumes or networks remain for %s.\n' "$project"
      exit 0
    fi
    # Branch-controlled compose files must not name volumes outside this project.
    command -v jq >/dev/null || fail 'jq is required to check volume names.'
    volume_names=$(compose config --format json | jq -r '.volumes // {} | to_entries[] | .value.name // .key') ||
      fail 'Cannot render Compose volumes.'
    while IFS= read -r name; do
      [[ -z "$name" || "$name" == "${project}_"* ]] || fail "Refusing volume outside the project: $name"
    done <<< "$volume_names"
    services=$(compose config --services) || fail 'Cannot render Compose services.'
    printf 'Removing containers, volumes and local images of %s\n' "$project"
    compose down --volumes --remove-orphans --rmi local
    # Exact names only, so a sibling worktree such as <name>-2 is never matched
    # (the operations image has an explicit name that down does not remove).
    images=("$operations_image")
    while IFS= read -r service; do [[ -z "$service" ]] || images+=("$project-$service:latest"); done <<< "$services"
    for image in "${images[@]}"; do
      if docker image inspect -- "$image" >/dev/null 2>&1; then docker rmi -- "$image" >/dev/null; printf 'Removed image %s\n' "$image"; fi
    done
    if "$prune_cache"; then
      # Build cache is shared; only entries no running build uses are removed, so
      # another environment's next build may be slower but nothing breaks.
      docker builder prune --all --force
    fi
    printf 'Removed %s. The worktree, its .env and bind-mounted files remain.\n' "$project"
    ;;
  -h|--help) usage ;;
  *) usage >&2; exit 1 ;;
esac
