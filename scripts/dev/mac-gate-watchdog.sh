#!/bin/bash
# One launchd tick. Lima's boot service is the sole VM starter.
set -euo pipefail

if (( $# != 5 )); then
  printf 'Usage: %s <Lima instance> <launchd service target> <heavy lock directory> <VM owner> <limactl path>\n' "$0" >&2
  exit 2
fi
instance=$1
service=$2
lock=$3
vm_owner=$4
limactl=$5

# shellcheck source=scripts/dev/mac-gate-lock.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/mac-gate-lock.sh"
if mac_gate_lock "$lock"; then
  state=$(sudo -n -H -u "$vm_owner" -- "$limactl" list --format '{{.Status}}' "$instance")
else
  status=$?
  # Another gate or a planned maintenance block owns the lock.
  [[ "$status" == 75 ]] && exit 0
  exit "$status"
fi
case "$state" in
  Running|Starting|Stopping|Installing) exit 0 ;;
  Stopped|Broken)
    printf 'Lima instance %s is %s; starting its launchd service.\n' "$instance" "$state"
    launchctl kickstart "$service"
    ;;
  *) printf 'Unexpected Lima state for %s: %s\n' "$instance" "$state" >&2; exit 1 ;;
esac
