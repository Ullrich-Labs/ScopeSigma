# Mac gate host

Run the gate **inside the Lima Linux VM** using the guest's Git, GitHub CLI and
Docker Engine. This keeps the checkout, Docker build context, bind mounts and gate
evidence on the guest filesystem. Configure GitHub independently inside the VM.
The gate can fetch and publish through its existing status writer. The Linux
container gate remains authoritative for merges. Run one heavy job at a time on the
host, including VM maintenance.

## Guest setup

Use a `vz` instance with native guest architecture, 8 CPUs, 13 GiB and Docker
Engine enabled. Keep OrbStack stopped on the dedicated Mac gate host to leave
memory for the VM. The host requires Lima 2.2 or later. In the guest use
`gh auth login --hostname github.com`, configure the Git credential helper if
using HTTPS, and set the Git author to the owner's GitHub no-reply identity.
Verify from the guest checkout without displaying credentials:

```bash
gh auth status --hostname github.com >/dev/null 2>&1
git ls-remote --exit-code origin HEAD >/dev/null
gh api repos/{owner}/{repo} --jq '.permissions.push'
docker info --format '{{.OSType}}/{{.Architecture}} {{.NCPU}} CPUs'
```

The permission lookup is read-only. Verify publication on the next authorized
clean pushed gate. A measurement run on an uncommitted tree records evidence
locally.

## Required system boot service

The dedicated Mac requires Lima's system LaunchDaemon so the VM starts before
any user logs in. The owner enables automatic startup after power failure in
Energy settings and confirms with `pmset -g custom` that AC power has
`autorestart 1` and `sleep 0`. Confirm with the owner that the disk-encryption
policy permits unattended boot and that the VM owner's home and Lima data are
available then.

As the Mac account that owns the VM, set `instance` to its Lima instance.
During a maintenance window, stop gate jobs, unload the old GUI watchdog if
installed (`launchctl bootout "gui/$(id -u)/local.mac-gate-host.watchdog"`), and
disable any prior Lima login registration with `limactl autostart disable "$instance"`.
Stop a manually started VM before switching. Register it for system boot.
This prompts for administrator approval.

```bash
limactl autostart enable --condition=boot --keep-alive=true "$instance"
service="system/io.lima-vm.daemon.$instance"
sudo launchctl print "$service"
```

Use one autostart registration per instance. Lima's keep-alive setting restarts
its host agent after an unexpected exit. See
[Lima automatic startup](https://lima-vm.io/docs/usage/autostart/).

## Watchdog and host lock

Install the watchdog as a system LaunchDaemon alongside Lima. The watchdog
inspects Lima as the VM owner and asks launchd to restart the system service
when the VM is stopped or broken. Keep the watchdog, its configuration and the
lock file root-owned because the watchdog needs system service control. Run the
following from the repository root as the Mac account that owns the VM.

```bash
support="/Library/Application Support/mac-gate-host"
heavy_lock="$support/heavy.lock.d"
label=local.mac-gate-host.watchdog
plist="/Library/LaunchDaemons/$label.plist"
vm_owner="$(id -un)"
lima="$(brew --prefix)/bin/limactl"
sudo launchctl print "$service" >/dev/null
sudo install -d -o root -g wheel -m 755 "$support" "$heavy_lock"
if [[ ! -e "$heavy_lock/lease" ]]; then
  sudo install -o root -g wheel -m 644 /dev/null "$heavy_lock/lease"
fi
sudo install -o root -g wheel -m 644 scripts/dev/mac-gate-lock.sh "$support/mac-gate-lock.sh"
sudo install -o root -g wheel -m 755 scripts/dev/mac-gate-watchdog.sh "$support/watchdog.sh"
watchdog_plist="$(mktemp)"
python3 - "$watchdog_plist" "$label" "$support" "$instance" "$service" "$heavy_lock" "$vm_owner" "$lima" <<'PYTHON'
import os
import plistlib
import sys

plist, label, support, instance, service, lock, owner, lima = sys.argv[1:]
with open(plist, "wb") as output:
    plistlib.dump({
        "Label": label,
        "ProgramArguments": ["/bin/bash", os.path.join(support, "watchdog.sh"),
                             instance, service, lock, owner, lima],
        "EnvironmentVariables": {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin"},
        "StartInterval": 60,
        "RunAtLoad": True,
        "StandardOutPath": os.path.join(support, "watchdog.log"),
        "StandardErrorPath": os.path.join(support, "watchdog.log"),
    }, output)
PYTHON
plutil -lint "$watchdog_plist"
sudo install -o root -g wheel -m 644 "$watchdog_plist" "$plist"
rm "$watchdog_plist"
sudo launchctl bootstrap system "$plist"
sudo launchctl print "system/$label"
```

Before resuming gate jobs, switch all gate and maintenance commands to the
shared lock helper below. The kernel releases the lock when the last holder
exits, including after an abrupt shutdown. Keep the lease file in place between
jobs and across reboots. The watchdog skips a tick while a gate or maintenance
process holds the lock.

Hold the lock during planned VM stops and updates. If the procedure requires
disabling Lima's keep-alive, boot out its service for the duration of the work.
Before releasing the lock, restore the system registrations and verify
`limactl list` and guest Docker health. If an upgrade changes the package-manager
prefix, refresh the Lima registration and watchdog configuration during that
maintenance window.

Coordinate the recovery test with the owner. Confirm both jobs are registered
in the system domain, leave a test gate holding the lock, then test reboot and
power-loss recovery without logging in. Verify from the guest that Docker
became healthy and that the next gate can acquire the lock. After the next
Lima or OrbStack update, repeat the system registration and guest Docker
checks and record the results.

## Checkout and run a task

Use the checkout in the project root on the machine where Git will run. Report
the hostname, branch, HEAD and dirty count. Proceed only when on clean `main`:

```bash
git fetch origin &&
git pull --ff-only origin main &&
git merge-base --is-ancestor "$base" HEAD &&
git worktree add -b "task/$slug" "$task_path" "$base"
```

Use a task path outside the main checkout. This same sync sequence works on
macOS and in the guest. Use quoted paths and keep the worktree on the guest
filesystem when running the container gate there. If the worker edits on the
Mac, transfer only the task changes to a guest worktree at the recorded base
for measurement. A normal gate can work from the guest's authenticated checkout
directly. Install the repository's pinned Node version in the guest and make it
available on PATH for non-interactive shells. The gate wrapper also checks
`$HOME/.local/bin/node` when Node is absent from PATH. The isolated
quality image contains the pinned Linux binary. If using it to bootstrap the
guest, copy to a temporary file, check against `.node-version`, then install
to the guest user's bin directory.

On macOS, acquire the shared lock before opening the guest shell for each gate,
including isolated setup. Exit that shell when the gate finishes to release
the lock. A path with the same name inside the guest does not reserve the host.

```bash
(
  source "$support/mac-gate-lock.sh"
  mac_gate_lock "$heavy_lock" || exit "$?"
  exec limactl shell "$instance"
)
```

Exit code 75 means the host lock is busy. From the guest task worktree,
initialize once and run with the measured settings:

```bash
scripts/isolated-dev-env.sh init
scripts/isolated-dev-env.sh check
SCOPESIGMA_E2E_WORKERS=3 SCOPESIGMA_UNIT_CPUS=2 scripts/gate.sh --base "$base" --full
```

These settings request three browser workers and one serial unit group. The
[gate host profile](GATE_HOST_PROFILE.md) describes how resource ceilings can
reduce the effective counts.
A trial with four browser workers and three serial unit groups passed, but the
next run failed four browser tests and left only 0.22 GiB of guest memory
available at peak. Keep the conservative profile for the gate queue.

Gate records include the requested and effective worker counts, wrapper times
and full verification lane timings. The dependency and quality image builds
retry transient download failures twice, with one- and two-second delays. The [isolated development guide](ISOLATED_DEVELOPMENT_ENVIRONMENT.md)
covers project ownership and evidence collection.
