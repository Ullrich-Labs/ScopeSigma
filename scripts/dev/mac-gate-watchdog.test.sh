#!/usr/bin/env bash
# Exercise the launchd boundary using disposable commands and locks.
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
temp=$(mktemp -d)
holder=
cleanup() {
  [[ -z "$holder" ]] || kill -KILL "$holder" 2>/dev/null || true
  rm -rf -- "$temp"
}
trap cleanup EXIT

mkdir "$temp/bin" "$temp/heavy.lock.d"
touch "$temp/heavy.lock.d/lease"
cat > "$temp/bin/sudo" <<'FAKE'
#!/bin/bash
[[ "$1 $2 $3 $4 $5" == '-n -H -u fixture-owner --' ]] || exit 2
shift 5
exec "$@"
FAKE
cat > "$temp/bin/limactl" <<'FAKE'
#!/bin/bash
[[ "$*" == "list --format {{.Status}} fixture" ]] || exit 2
printf '%s\n' "$FIXTURE_STATUS"
FAKE
cat > "$temp/bin/launchctl" <<'FAKE'
#!/bin/bash
# The watchdog must still hold the lease at kickstart time.
source "$FIXTURE_LOCK_HELPER"
if (mac_gate_lock "$FIXTURE_LOCK"); then
  exit 3
else
  [[ "$?" == 75 ]] || exit 4
fi
printf '%s\n' "$*" >> "$FIXTURE_CALLS"
FAKE
chmod +x "$temp/bin/"*
export PATH="$temp/bin:$PATH" FIXTURE_LOCK="$temp/heavy.lock.d" FIXTURE_CALLS="$temp/calls"
export FIXTURE_LOCK_HELPER="$root/scripts/dev/mac-gate-lock.sh"
service="system/io.lima-vm.daemon.fixture"
watchdog() {
  FIXTURE_STATUS=$1 /bin/bash "$root/scripts/dev/mac-gate-watchdog.sh" \
    fixture "$service" "$FIXTURE_LOCK" fixture-owner "$temp/bin/limactl"
}

watchdog Running
[[ ! -e "$FIXTURE_CALLS" ]]

# Residue from the old directory lock (including an owner PID) cannot
# prevent recovery after reboot.
printf 'old gate owner PID %s\n' "$$" > "$FIXTURE_LOCK/owner"
watchdog Stopped
[[ "$(cat "$FIXTURE_CALLS")" == "kickstart $service" ]]
rm "$FIXTURE_CALLS"

(
  # shellcheck source=scripts/dev/mac-gate-lock.sh
  source "$FIXTURE_LOCK_HELPER"
  mac_gate_lock "$FIXTURE_LOCK"
  touch "$temp/locked"
  exec sleep 60
) &
holder=$!
for (( tick=0; tick<100; tick++ )); do
  [[ ! -e "$temp/locked" ]] || break
  sleep 0.02
done
[[ -e "$temp/locked" ]]
watchdog Stopped
[[ ! -e "$FIXTURE_CALLS" ]]

# SIGKILL leaves the lock directory and file in place with no cleanup trap.
kill -KILL "$holder"
wait "$holder" 2>/dev/null || [[ "$?" == 137 ]]
holder=
[[ -f "$FIXTURE_LOCK/lease" ]]
watchdog Broken
[[ "$(cat "$FIXTURE_CALLS")" == "kickstart $service" ]]
printf '%s\n' 'Mac gate watchdog tests passed'
