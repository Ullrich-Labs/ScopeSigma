#!/usr/bin/env bash
# Fresh installation only. Never upgrades, deletes data, installs packages or uses sudo.
set -euo pipefail
set +x
umask 077
common_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
[[ -f $common_dir/release-common.sh && ! -L $common_dir/release-common.sh ]] || { printf 'Error: Missing regular bundle file: release-common.sh\n' >&2; exit 1; }
# In a bundle (SHA256SUMS or manifest.json present), check the helper against its single
# SHA256SUMS record before sourcing it, so a corrupted or mismatched helper never runs.
# A source checkout has neither file. Replacing the whole extracted bundle is detected only by
# the release-page .sha256 file, as for install.sh itself.
if [[ -e $common_dir/SHA256SUMS || -e $common_dir/manifest.json ]]; then
  [[ -f $common_dir/SHA256SUMS && ! -L $common_dir/SHA256SUMS ]] || { printf 'Error: Missing regular bundle file: SHA256SUMS\n' >&2; exit 1; }
  common_sum=$(LC_ALL=C awk 'substr($0, 65) == "  release-common.sh" { n++; hash = substr($0, 1, 64) }
    END { if (n == 1 && length(hash) == 64 && hash !~ /[^0-9a-f]/) print hash }' "$common_dir/SHA256SUMS")
  [[ -n $common_sum && $(sha256sum < "$common_dir/release-common.sh") == "$common_sum  -" ]] \
    || { printf 'Error: release-common.sh does not match SHA256SUMS; nothing was installed.\n' >&2; exit 1; }
  unset common_sum
fi
source "$common_dir/release-common.sh"
usage() {
  cat <<'HELP'
Usage: ./install.sh [--hostname <DNS-name-or-IPv4>] [--port <port>]
  [--install-dir <new-directory>] [--project-name <name>]
  [--bind-address 0.0.0.0|127.0.0.1] [--demo|--no-demo] [--yes]
Defaults: port 8080, ~/scopesigma, project scopesigma, all IPv4 interfaces, demo yes.
--yes accepts defaults; --hostname (or its environment variable) is still required.
Environment equivalents: SCOPESIGMA_INSTALL_HOSTNAME, SCOPESIGMA_INSTALL_PORT,
SCOPESIGMA_INSTALL_DIR, SCOPESIGMA_INSTALL_PROJECT_NAME, SCOPESIGMA_INSTALL_BIND_ADDRESS,
SCOPESIGMA_INSTALL_DEMO (yes/no), SCOPESIGMA_INSTALL_YES (yes/no).
Requires Linux x86_64, Bash >=4, Docker Engine >=24.0, Compose plugin >=2.24,
12 GiB free on the installation and Docker filesystems, and an unused TCP port.
If Docker's data directory is not visible here, its disk check warns and is skipped.
No host Node.js, pnpm, PostgreSQL, curl, Python or Git is needed.
HELP
}
(( BASH_VERSINFO[0] >= 4 )) || fail 'Bash 4 or newer is required.'
hostname=${SCOPESIGMA_INSTALL_HOSTNAME:-}
port=${SCOPESIGMA_INSTALL_PORT:-8080}
install_dir=${SCOPESIGMA_INSTALL_DIR:-${HOME:-/tmp}/scopesigma}
project=${SCOPESIGMA_INSTALL_PROJECT_NAME:-scopesigma}
bind_address=${SCOPESIGMA_INSTALL_BIND_ADDRESS:-0.0.0.0}
demo=${SCOPESIGMA_INSTALL_DEMO:-yes}
yes=${SCOPESIGMA_INSTALL_YES:-no}
while (( $# )); do
  case "$1" in
    --hostname|--port|--install-dir|--project-name|--bind-address)
      [[ $# -ge 2 ]] || fail "$1 requires a value."
      case "$1" in
        --hostname) hostname=$2 ;; --port) port=$2 ;; --install-dir) install_dir=$2 ;;
        --project-name) project=$2 ;; --bind-address) bind_address=$2 ;;
      esac
      shift 2 ;;
    --demo) demo=yes; shift ;; --no-demo) demo=no; shift ;; --yes) yes=yes; shift ;;
    --help|-h) usage; exit 0 ;;
    *) fail "Unknown option: $1" ;;
  esac
done
[[ $yes == yes || $yes == no ]] || fail 'SCOPESIGMA_INSTALL_YES must be yes or no.'
[[ $demo == yes || $demo == no ]] || fail 'SCOPESIGMA_INSTALL_DEMO must be yes or no.'
if [[ $yes == no ]]; then
  [[ -t 0 ]] || fail 'Non-interactive input requires --yes; see --help.'
  read -r -p "Hostname or IPv4 address users will type${hostname:+ [$hostname]}: " answer
  hostname=${answer:-$hostname}
  read -r -p "HTTP port [$port]: " answer; port=${answer:-$port}
  read -r -p "New installation directory [$install_dir]: " answer; install_dir=${answer:-$install_dir}
  read -r -p "Load labelled synthetic demo projects? [$demo]: " answer; demo=${answer:-$demo}
fi
[[ $demo == yes || $demo == no ]] || fail 'Answer yes or no for the synthetic demo.'
[[ $project =~ ^[a-z0-9][a-z0-9_-]{0,62}$ ]] || fail 'Compose project must be 1-63 lowercase letters, digits, underscores or hyphens.'
if [[ ! $port =~ ^[0-9]{1,5}$ ]] || (( 10#$port < 1 || 10#$port > 65535 )); then
  fail 'Port must be an integer from 1 to 65535.'
fi
port=$((10#$port))
[[ $port != 3000 ]] || fail 'Port 3000 is reserved; choose a different port.'
[[ $bind_address == 0.0.0.0 || $bind_address == 127.0.0.1 ]] || fail '--bind-address must be 0.0.0.0 (trusted LAN) or 127.0.0.1 (loopback).'
hostname=$(printf '%s' "$hostname" | LC_ALL=C tr '[:upper:]' '[:lower:]')
[[ -n $hostname && ${#hostname} -le 253 && $hostname != *[!a-z0-9.-]* ]] || fail 'Provide one exact DNS hostname or IPv4 address, without scheme, port, path or trailing dot.'
IFS='.' read -r -a labels <<< "$hostname"
[[ $hostname != *. && $hostname != .* ]] || fail 'Hostname must not start or end with a dot.'
for label in "${labels[@]}"; do
  [[ $label =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || fail 'Invalid hostname label.'
done
if [[ $hostname =~ ^[0-9.]+$ ]]; then
  [[ ${#labels[@]} == 4 ]] || fail 'Use a full IPv4 address.'
  for label in "${labels[@]}"; do
    if [[ ! $label =~ ^(0|[1-9][0-9]{0,2})$ ]] || (( 10#$label > 255 )); then fail 'Invalid IPv4 address.'; fi
  done
fi
[[ $install_dir != *$'\n'* && $install_dir != *$'\r'* && $install_dir != *[\$\`\'\"\\]* ]] || fail 'Installation path cannot contain quotes, backslashes, dollar signs, backticks or line breaks.'
[[ $install_dir == /* ]] || install_dir="$PWD/$install_dir"
[[ ! -e $install_dir && ! -L $install_dir ]] || fail "Installation directory already exists: $install_dir. Refusing to overwrite data or credentials. Use the recorded project: cd '$install_dir' && docker compose start (or stop)."
[[ $(uname -s) == Linux ]] || fail 'Linux is required; Windows and macOS are unsupported.'
[[ $(uname -m) == x86_64 ]] || fail 'x86_64 (linux/amd64) is required.'
for tool in docker sha256sum awk df od tr cp mkdir chmod sort head wc tail date mktemp mv; do command -v "$tool" >/dev/null || fail "Missing prerequisite: $tool. Install it yourself, then retry."; done
[[ -z ${DOCKER_HOST:-} && -z ${DOCKER_CONTEXT:-} ]] || fail 'Unset DOCKER_HOST and DOCKER_CONTEXT; installation uses the local default daemon.'
# Discard inherited Compose, credential and interpolation overrides. Never source .env.
docker_cmd info >/dev/null 2>&1 || fail 'Docker Engine daemon is not reachable by the current user. Install/start Docker and grant this user access; the installer never runs sudo.'
engine=$(docker_cmd version --format '{{.Server.Version}}')
version_at_least "$engine" 24.0.0 || fail 'Docker Engine >=24.0 is required.'
compose_version=$(docker_cmd compose version --short 2>/dev/null) || fail 'Docker Compose plugin is missing; version >=2.24 is required.'
version_at_least "$compose_version" 2.24.0 || fail 'Docker Compose plugin >=2.24 is required.'
existing=$(docker_cmd ps -aq --filter "label=com.docker.compose.project=$project")
[[ -z $existing ]] || fail "Compose project $project already has containers. Refusing to overwrite it; use its existing Compose file to start/stop it."
existing=$(docker_cmd volume ls -q --filter "label=com.docker.compose.project=$project")
[[ -z $existing ]] || fail "Compose project $project already has volumes. Refusing to overwrite data."
for volume in "${project}_database" "${project}_backups"; do
  ! docker_cmd volume inspect "$volume" >/dev/null 2>&1 || fail "Installation volume $volume already exists. Refusing to reuse it."
done
! docker_cmd network inspect "${project}_default" >/dev/null 2>&1 || fail "Installation network ${project}_default already exists. Refusing to reuse it."
parent=$(dirname -- "$install_dir")
space_path=$parent
while [[ ! -d $space_path ]]; do space_path=$(dirname -- "$space_path"); done
check_space() {
  local available
  available=$(df -Pk -- "$1" | awk 'NR==2 {print $4}') || fail "Cannot check free disk space on $1."
  if [[ ! $available =~ ^[0-9]+$ ]] || (( available < 12 * 1024 * 1024 )); then
    fail "At least 12 GiB free disk space is required on $1."
  fi
}
check_space "$space_path"
docker_root=$(docker_cmd info --format '{{.DockerRootDir}}') || fail 'Cannot read the Docker data directory.'
[[ -n $docker_root ]] || fail 'Docker did not report a data directory.'
if [[ -d $docker_root ]]; then
  check_space "$docker_root"
else
  printf 'Warning: Skipping Docker free disk space check: %s is not a directory visible to this installer.\nEnsure at least 12 GiB is free in the Docker daemon VM or data disk before continuing. The installation filesystem check passed.\n' "$docker_root" >&2
fi
[[ -r /proc/net/tcp ]] || fail 'Cannot inspect TCP listeners in /proc/net/tcp.'
tcp_files=(/proc/net/tcp)
[[ ! -r /proc/net/tcp6 ]] || tcp_files+=(/proc/net/tcp6)
printf -v hex_port '%04X' "$port"
if awk -v port="$hex_port" '$4=="0A" {split($2,a,":"); if(a[2]==port) found=1} END {exit !found}' "${tcp_files[@]}"; then
  fail "TCP port $port is already listening."
fi
[[ -z $(docker_cmd ps -q --filter "publish=$port") ]] || fail "Port $port is already published by Docker."
bundle=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
cd -- "$bundle"
validate_checksums
printf 'Loading verified release images (no registry access)...\n'
docker_cmd load --input "$bundle/images.tar"
runtime_image=$(awk -F "'" '/^  app:/ {app=1; next} app && /image:/ {print $2; exit}' compose.yaml)
[[ $runtime_image == scopesigma-release-runtime:* ]] || fail 'Invalid runtime image name.'
# Read JSON using the shipped Node binary; host runtimes are not prerequisites.
manifest_info=$(validate_manifest) || fail 'Cannot validate the bundle manifest.'
mapfile -t manifest_fields <<< "$manifest_info"
revision=${manifest_fields[0]} migration_count=${manifest_fields[1]}
printf 'Bundle status: %s\nRevision: %s\n' "${manifest_fields[2]}" "$revision"
# Image Id is store-specific (classic config digest vs containerd index digest).
# The checked archive binds the content; validate presence/platform here and the
# running revision/schema below. Keep build-side IDs in the manifest for evidence.
for image_record in "${manifest_fields[@]:5}"; do
  image=${image_record%% *}
  [[ $(docker_cmd image inspect --format '{{.Os}}/{{.Architecture}}' "$image") == linux/amd64 ]] || fail "Loaded image must be linux/amd64: $image"
done
# Atomic directory creation arbitrates simultaneous installers; no overwrite option.
mkdir -p -- "$parent"
mkdir -m 700 -- "$install_dir" || fail 'Cannot create a new install directory; it may already exist.'
install_dir=$(cd -- "$install_dir" && pwd -P)
created=true started=false stage='writing private installation configuration'
compose() {
  docker_cmd compose --project-directory "$install_dir" --env-file "$install_dir/.env" \
    --project-name "$project" -f "$install_dir/compose.yaml" "$@"
}
finish() {
  local code=$?
  trap - EXIT
  if (( code != 0 )) && [[ $created == true ]]; then
    printf '\nINSTALL FAILED: %s\n' "$stage" >&2
    if [[ $started == true ]]; then
      compose stop || printf 'Could not stop the installation; run the stop command below.\n' >&2
    fi
    printf "Installation kept intact. Logs: cd '%s' && docker compose --project-name '%s' logs\nStop: cd '%s' && docker compose --project-name '%s' stop\n" "$install_dir" "$project" "$install_dir" "$project" >&2
  fi
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cp -- "$bundle/compose.yaml" "$bundle/manifest.json" "$bundle/INSTALL.md" "$bundle/LICENSE" "$bundle/LICENSING.md" "$bundle/THIRD_PARTY_NOTICES.md" "$install_dir/"
random_password() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
owner_password=$(random_password)
app_password=$(random_password)
purge_password=$(random_password)
for password in "$owner_password" "$app_password" "$purge_password"; do
  [[ $password =~ ^[0-9a-f]{64}$ ]] || fail 'Cannot generate private database credentials.'
done
unset password
{
  printf '# ScopeΣ private installation configuration. Do not share or commit.\n'
  printf 'COMPOSE_PROJECT_NAME=%s\nSCOPESIGMA_PORT=%s\nSCOPESIGMA_BIND_ADDRESS=%s\nSCOPESIGMA_ALLOWED_HOSTS=%s\n' "$project" "$port" "$bind_address" "$hostname"
  printf 'POSTGRES_PASSWORD=%s\n' "$owner_password"
  printf 'APP_DB_PASSWORD=%s\n' "$app_password"
  printf 'PURGE_DB_PASSWORD=%s\n' "$purge_password"
  cat <<'CONFIG'
SCOPESIGMA_TIME_ZONE=UTC
# Super admin starts disabled. See the self-hosting reference for private password-hash setup.
SCOPESIGMA_ADMIN_PASSWORD_HASH=
# Optional new-issue URL. Unset means the ScopeΣ GitHub new-issue page.
# SCOPESIGMA_BUG_REPORT_URL=
CONFIG
} > "$install_dir/.env"
chmod 600 "$install_dir/.env"
unset owner_password app_password purge_password
stage='initialising PostgreSQL with private owner credentials'
started=true
compose up -d --no-deps --no-build --pull never --wait --wait-timeout 120 postgres
stage='applying migrations and provisioning restricted application and purge logins'
compose run --rm --no-deps --pull never -T migrate
if [[ $demo == yes ]]; then
  stage='loading the labelled synthetic demo through the restricted application role'
  # The container shell expands its connection; no credential is put in host argv.
  # shellcheck disable=SC2016
  compose --profile tools run --rm --no-deps --pull never -T operations \
    sh -c 'DATABASE_URL="$APPLICATION_DATABASE_URL" exec pnpm scope:demo --synthetic'
fi
stage='starting the application'
compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 app
stage='probing health/readiness, About revision, migrations, Projects and wrong Host refusal'
probe_installation
stage='writing installation record'
compose_sha=$(sha256sum "$install_dir/compose.yaml" | awk '{print $1}')
manifest_sha=$(sha256sum "$install_dir/manifest.json" | awk '{print $1}')
record_version=null
[[ -z ${manifest_fields[3]} ]] || record_version=\"${manifest_fields[3]}\"
record_tmp=$(mktemp "$install_dir/.installation.json.XXXXXX")
# Only already validated, restricted ASCII values enter JSON; no hostname or secrets.
printf '{\n  "formatVersion": 1,\n  "version": %s,\n  "label": "%s",\n  "releaseStatus": "%s",\n  "revision": "%s",\n  "projectName": "%s",\n  "composeSha256": "%s",\n  "manifestSha256": "%s",\n  "installedAt": "%s",\n  "updatedAt": null,\n  "writtenBy": "install.sh"\n}\n' \
  "$record_version" "${manifest_fields[4]}" "${manifest_fields[2]}" "$revision" "$project" "$compose_sha" "$manifest_sha" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$record_tmp"
chmod 600 "$record_tmp"
mv -- "$record_tmp" "$install_dir/installation.json"

stage='complete'
cat <<DONE

ScopeΣ is ready: http://$hostname:$port
Install directory: $install_dir
Private configuration: $install_dir/.env (mode 600)

Run these commands from: cd '$install_dir'
Stop:      docker compose --project-name '$project' stop
Start (healthy ordinary operation only): docker compose --project-name '$project' start
Logs:      docker compose --project-name '$project' logs --tail 100 -f
Uninstall containers/network (keeps data): docker compose --project-name '$project' down
For manual data deletion after a verified backup, see the explicit commands in INSTALL.md.
Backup:    docker compose --project-name '$project' --profile tools run --rm --no-deps --pull never operations pnpm db:backup
Backups are in the '${project}_backups' named volume; copy the dump AND matching .json to protected storage on another device.
Super admin (ADR-053): in a private terminal, run:
  docker compose --project-name '$project' --profile tools run --rm --no-deps --pull never operations pnpm admin:password hash
Store the printed hash assignment privately in .env, then:
  docker compose --project-name '$project' up -d --no-deps --no-build --pull never app
Open About -> Super admin. The shared password does not provide user authentication.
Never start/up the app after a STOPPED_* update outcome. Preserve its record/backup and obtain an operator recovery decision.
For network and resource limits, see docs/operations/SELF_HOSTING_REFERENCE.md#network-and-resource-limits
See the bundled INSTALL.md for backup export and configuration.
DONE
