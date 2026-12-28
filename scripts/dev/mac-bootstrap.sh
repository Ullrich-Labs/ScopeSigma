#!/bin/bash
# This entry point must run with the system Bash 3.2.
set -u

aliases=()
install=false
usage() {
  printf 'Usage: %s [--install] [--ssh-alias HOST ...]\n' "$0"
}
while [[ $# -gt 0 ]]; do
  case $1 in
    --install) install=true ;;
    --ssh-alias)
      if [[ $# -lt 2 || ! $2 =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$ ]]; then
        usage >&2
        exit 2
      fi
      aliases+=("$2")
      shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done

if [[ $(uname -s) != Darwin ]]; then
  printf 'FAIL Run this check on macOS.\n' >&2
  exit 1
fi

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P) || exit 1
status=0
report() { printf '%-4s %s\n' "$1" "$2"; }
fail() { report FAIL "$1"; status=1; }
bundle_fix='Run scripts/dev/mac-bootstrap.sh --install and follow the PATH setup in the Mac guide.'

if command -v brew >/dev/null; then
  report OK Homebrew
  if $install; then
    brew bundle --no-upgrade --file="$root/Brewfile" ||
      fail 'Homebrew Bundle failed. Resolve the error above and rerun with --install.'
  fi
else
  fail 'Homebrew missing from PATH. Follow https://brew.sh/ and run brew shellenv as directed.'
fi

if docker_info=$(docker info --format '{{.OperatingSystem}} {{.MemTotal}}' 2>/dev/null) &&
  [[ $docker_info =~ ^OrbStack[[:space:]]+([0-9]+)$ ]]; then
  memory=${BASH_REMATCH[1]}
  if (( memory < 10 * 1024 * 1024 * 1024 )); then
    report WARN 'OrbStack has under 10 GiB of Docker memory. Increase the limit in OrbStack settings if available.'
  else
    report OK 'OrbStack Docker has at least 10 GiB of memory.'
  fi
else
  fail 'OrbStack Docker unavailable. Open OrbStack and run docker context use orbstack. For installation use --install.'
fi
docker compose version >/dev/null 2>&1 ||
  fail 'Docker Compose unavailable. Enable the Docker CLI tools in OrbStack.'

bash_version=$(bash -c 'printf "%s\n" "$BASH_VERSION"' 2>/dev/null)
if [[ $bash_version =~ ^[0-9]+\. ]] && (( ${bash_version%%.*} >= 4 )); then
  report OK "Bash $bash_version"
else
  fail "Bash 4+ required on PATH (found ${bash_version:-missing}). $bundle_fix"
fi

for tool in realpath timeout find; do
  if tool_version=$("$tool" --version 2>/dev/null) && [[ $tool_version == *GNU* ]]; then
    report OK "GNU $tool"
  else
    fail "GNU $tool required on PATH. $bundle_fix"
  fi
done

for tool in flock setsid git gh; do
  if "$tool" --version >/dev/null 2>&1; then
    report OK "$tool"
  else
    fail "$tool required on PATH. $bundle_fix"
  fi
done
# Check credentials without printing account details or tokens.
if command -v gh >/dev/null; then
  if gh auth status --hostname github.com >/dev/null 2>&1; then
    report OK 'GitHub CLI authentication'
  else
    fail 'GitHub CLI authentication required. Run gh auth login --hostname github.com.'
  fi
fi

python_version=$(python3 --version 2>/dev/null)
if [[ $python_version =~ ^Python[[:space:]]+3\.([0-9]+)\. ]] &&
  (( ${BASH_REMATCH[1]} >= 13 )); then
  report OK "$python_version"
else
  fail "Python 3.13+ required on PATH (found ${python_version:-missing}). $bundle_fix"
fi

node_pin=$(cat "$root/.node-version")
pnpm_pin=$(sed -nE 's/^[[:space:]]*"packageManager":[[:space:]]*"pnpm@([0-9]+\.[0-9]+\.[0-9]+)"[,]?[[:space:]]*$/\1/p' "$root/package.json")
node_version=$(node --version 2>/dev/null)
# Avoid package-manager version switching and downloads during the check.
pnpm_version=$(cd / && COREPACK_ENABLE_NETWORK=0 COREPACK_DEFAULT_TO_LATEST=0 \
  npm_config_manage_package_manager_versions=false pnpm --version 2>/dev/null)
if [[ $node_pin =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  if [[ $node_version == "v$node_pin" ]]; then
    report OK "Node $node_version"
  else
    fail "Node $node_pin required (found ${node_version:-missing}). With nvm, run nvm install $node_pin && nvm use $node_pin."
  fi
else
  fail 'Restore the Node pin in .node-version.'
fi
if [[ $pnpm_pin =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  if [[ $pnpm_version == "$pnpm_pin" ]]; then
    report OK "pnpm $pnpm_version"
  else
    fail "pnpm $pnpm_pin required (found ${pnpm_version:-missing}). With pinned Node active, run npm install --global pnpm@$pnpm_pin."
  fi
else
  fail 'Restore the pnpm packageManager pin in package.json.'
fi

mask=$(umask)
if (( mask & 0055 )); then
  fail "Checkout umask is $mask. Run umask 022 before creating an isolated worktree."
else
  report OK "Checkout umask $mask"
fi
if [[ -z $(/usr/bin/find "$root/scripts/deploy.sh" -perm -055 -print) ]]; then
  fail 'Existing checkout lacks read/execute permissions on scripts/deploy.sh. Recreate it under umask 022.'
fi

if [[ ${#aliases[@]} -eq 0 ]]; then
  report INFO 'Supply --ssh-alias HOST for each fleet alias to inspect.'
else
  for alias_name in "${aliases[@]}"; do
    if ssh -G "$alias_name" </dev/null >/dev/null 2>&1; then
      report INFO "SSH $alias_name resolves local configuration. Connectivity unchecked."
    else
      report WARN "SSH $alias_name could not be evaluated. Run ssh -G $alias_name."
    fi
  done
fi

exit "$status"
