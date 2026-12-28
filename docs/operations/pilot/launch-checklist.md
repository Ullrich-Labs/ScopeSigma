# Pilot launch checklist

This is a reusable procedure, not a record of a particular installation's approval.
Keep participants, completed gates, execution evidence and authorization in the private
pilot records. Use [INTERNAL_PILOT_PLAN.md](../INTERNAL_PILOT_PLAN.md#decisions-and-launch-gates)
to agree the boundary before executing any live action.

Live capture, data hygiene and checkpoints require approval for the specific installation.
Use the served checkout and private environment, never a task worktree. Restore drills
use a separate linked worktree and isolated Compose project with no live resources.

| Gate | Owner action | Evidence kept privately |
|---|---|---|
| L-1 | Assign accountable roles and participants | Named roles and coverage |
| L-2 | Agree eligible tasks, allowed writes, dates and stop conditions | Signed pilot boundary |
| L-3 | Set the investment cap and workflow targets | Private investment sheet |
| L-4 | Review the exact candidate revision and known limitations | Candidate review |
| L-5 | Verify an off-device copy, restore it in isolation and perform the human check below | Copy/restore receipt and browser result |
| L-6 | Confirm checkpoint responsibility, retention, recovery objectives and storage protection | Backup-policy decision |
| L-7 | Review project visibility and any approved data hygiene | Owner-approved disposition |
| L-8 | Verify the approved network boundary | Exposure checks below |
| L-9a | Check that the operator guide matches the candidate | Guide revision or explicit deferral |
| L-9 | Walk the current labels at desktop and compact-laptop widths | Label check |
| L-10 | Prepare comparable synthetic tasks and independently review any private source cases | Answer keys and review |
| L-11 | Create access-restricted private pilot records | Folder and backup arrangement |
| L-12 | Set up browser-local attribution and record participant viewport sizes | Setup check |
| L-13 | Verify application health and a sufficiently recent checkpoint | Session-start record |
| L-13a | Configure and test the restart alert without restarting PostgreSQL. **Skipped for now** (owner decision 2026-11-13, option C); the planned replacement is the diagnosis page in #108 | Alert target and test result (none while skipped) |
| L-14 | Sign the pilot authorization separately | Explicit owner authorization |

## L-5 — D-081 off-device copy and restore drill

Restore only backups from the server's own backup directory or verified against the
SHA-256 recorded in the deployment record or purge log. A dump runs as the admin role
in the new database.

D-081 requires an off-device copy, a verified restore **from that copy**, and a
human browser check. The script validates all three hashes, uses the existing
`pnpm db:restore`, and probes a separate restricted-role inspection app. A successful
automated drill leaves the human check pending; it does not complete L-5 by itself.
Use only a trusted ScopeΣ archive: checksums detect damaged bytes, not its creator.

**Prerequisite (true from the deploy shipping this change onward):** the deployed revision must contain `scripts/ops/restore-drill.sh` with
`prepare` and `stop-inspection`. If absent, stop and have the technical owner ship this
tooling with a recorded deployed revision before handing L-5 to the operator. Do not
substitute an unrelated checkout or build a live image for the drill.

Allow time for cold builds, medium handling and the mandatory human checks.
Measure the complete attended recovery duration in the private rehearsal record.

Use **one Bash terminal on the Dell** and keep it open through all steps, including
medium detach/reattach. Paste one block at a time, read its output, and stop on any error or **STOP** message.
The blocks do not enable shell-exiting options; a failure leaves the terminal open.
Record each variable value in the private checkpoint log as you set it (no credentials). If the terminal
closes, set `TOOLING`, `MEDIUM`, `DEPLOYED`, `ARCHIVE`, `MEDIUM_ARCHIVE`, `DRILL_TREE`,
`DRILL_PROJECT` and `RETRIEVED` again from the private checkpoint log before continuing.
`PACKAGE` is needed only for the fallback capture and is cleared after its copy.

1. **Choose and attach the medium.** Use the agreed encrypted external drive or an
   access-restricted share on another physical device. Confirm the mount is present
   and writable. A second folder or partition on the Dell does not protect against
   host loss. Record the custodian, protection and key holder privately. The device
   check is a guard, not proof of physical separation. Replace the medium mount:

```bash
umask 077
unset "${!COMPOSE_@}" DOCKER_HOST DOCKER_CONTEXT SCOPESIGMA_OPERATIONS_IMAGE
TOOLING='<served-checkout>'
MEDIUM='<usb-mount>'
PACKAGE=''
DEPLOYED=$(awk -F= '$1=="SOURCE_REVISION"{print $2}' "$TOOLING/.env") || echo 'STOP: cannot read SOURCE_REVISION; ask the technical owner.'
[[ "$DEPLOYED" =~ ^[0-9a-fA-F]{40}$ ]] || echo 'STOP: invalid SOURCE_REVISION; ask the technical owner.'
test -x "$TOOLING/scripts/ops/restore-drill.sh" || echo 'STOP: tooling is absent; ask the technical owner to deploy this change.'
git -C "$TOOLING" cat-file -e "$DEPLOYED:scripts/ops/restore-drill.sh" || echo 'STOP: deployed revision lacks restore-drill.sh; ask the technical owner.'
test -d "$MEDIUM" && test -w "$MEDIUM" || echo 'STOP: attach/unlock the intended writable medium before continuing.'
```

   `DEPLOYED` comes from the recorded runtime revision in `.env`, not About's short
   display value. A missing/duplicate/invalid value or missing script is a stop condition.

2. **Capture a backup.** Preferred: on a second trusted-LAN device open
   `https://<site-host>/`, save edits, then **Settings (gear) → Download backup** →
   **Create and download backup**. Wait for **Download started.** and a completed
   browser download. Transfer those exact downloaded bytes, without replacement,
   to a new local folder on the Dell (for example under Downloads). Compare SHA-256
   on both devices: Linux `sha256sum`, macOS `shasum -a 256`, or PowerShell
   `Get-FileHash -Algorithm SHA256`. A different server-side copy does not prove the
   downloaded bytes survived. Set the actual host path:

```bash
ARCHIVE='<operator-home>/Downloads/ScopeSigma-<actual-filename>.tar.gz'
sha256sum "$ARCHIVE" || echo 'STOP: archive unreadable; confirm the completed download and path.'
```

   Alternative, if browser download is unavailable: use the existing operations
   image in the served checkout. First follow the
   [pre-deploy PostgreSQL check](../../11_OPERATIONS_BACKUP_AND_SECURITY.md#pre-deploy-postgresql-check-and-host-upgrades-d-116).
   Record source revision/dirty state as in the recovery runbook; **do not build a
   live image**. Replace `DUMP` with the basename printed in `dumpPath`. This proves
   an operations capture, not browser download. The private packaging folder will
   be deleted only after a successful verified copy in step 3.

```bash
# Read-only existence check: never let a missing recorded image trigger a build.
if cd "$TOOLING" && docker image inspect scopesigma-site-operations:dell >/dev/null; then
  flock -w 7200 <operator-home>/tmp/scopesigma-gate.lock \
    docker compose run --rm --no-deps --pull never operations pnpm db:backup </dev/null \
    || echo 'STOP: backup failed; keep the output and ask the technical owner.'
else
  echo 'STOP: served directory or recorded operations image missing; do not build it; ask the technical owner.'
fi
# Continue only after COMPLETE, dumpPath, metadataPath and checksum were printed.
DUMP='scopesigma-<actual-filename>.dump'
if PACKAGE=$(mktemp -d <operator-home>/tmp/d081-package.XXXXXX); then
  ARCHIVE="$PACKAGE/ScopeSigma-${DUMP%.dump}.tar.gz"
  tar -czf "$ARCHIVE" -C "$TOOLING/reports/private/backups" -- "$DUMP" "$DUMP.json" \
    || echo 'STOP: packaging failed; keep the folder and check the actual dump filename.'
else
  echo 'STOP: cannot create private packaging folder; check storage before retrying.'
fi
```

3. **Make the protected copy.** Never use `--allow-same-device` for L-5. The script
   keeps the source intact and refuses an existing destination.

```bash
"$TOOLING/scripts/ops/restore-drill.sh" copy "$ARCHIVE" "$MEDIUM" \
  || echo 'STOP: copy failed; retain its folder, resolve the reported fault, then use a new label.'
# Expected: COPY PASS and Archive on medium: <full path>.
```

   On `COPY FAIL`, keep the partial folder unchanged and report the reason; rename
   nothing and do not repair its metadata. After the fault is resolved, the same
   archive may be retried into a new directory with a new label:

```bash
# Run only for an intentional second attempt after resolving the failure.
"$TOOLING/scripts/ops/restore-drill.sh" copy "$ARCHIVE" "$MEDIUM" --label retry2 \
  || echo 'STOP: retry failed; retain both folders and report the reason.'
```

   After **one successful copy**, set `MEDIUM_ARCHIVE` to that command's printed path.
   Delete only the fallback packaging folder if it was used; retain the original
   server dump/metadata and all medium evidence. Do not run the retry block after
   a successful first attempt just to follow every block on this page.

```bash
MEDIUM_ARCHIVE='<usb-mount>/scopesigma-d081-<stem-or-labelled-stem>/<archive>.tar.gz'
if [[ -n "$PACKAGE" ]]; then
  if [[ "$PACKAGE" == '<operator-home>'/tmp/d081-package.* ]] && test -d "$PACKAGE"; then
    rm -r -- "$PACKAGE" && PACKAGE='' || echo 'STOP: packaging cleanup failed; retain the path and report it.'
  else
    echo 'STOP: unexpected PACKAGE path; remove nothing and ask the technical owner.'
  fi
fi
(cd "$(dirname "$MEDIUM_ARCHIVE")" && sha256sum -c --ignore-missing SHA256SUMS) \
  || echo 'STOP: medium archive check failed; retain everything and report the mismatch.'
```

   Keep `SHA256SUMS` **and** `copy-record.json` beside the archive. The two inner
   checksum lines describe files inside the archive; `--ignore-missing` checks the
   archive here, and `drill` checks all three after extraction. Safely detach/reattach
   the drive, or reconnect/retrieve the approved remote copy, without closing the
   terminal. Preserve the `scopesigma-d081-*` directory name and both provenance
   files if transferring it again. Do not substitute the source archive.

4. **Prepare a drill worktree at the deployed revision.** Use a new neutral directory
   outside T3's managed worktrees. Git, Docker/Compose, Python 3, GNU tar/coreutils,
   curl, jq and ss must be available; allow space for images and the recovered DB.
   `prepare` uses sanitized, explicitly pinned Compose settings, validates its exact
   isolated images/volumes/URLs, then builds only this project's operations and pilot
   images. Inherited image/interpolation variables cannot retag a live image.
   The checkout runs under `umask 022` in a subshell: under step 1's `umask 077` the
   files would be private to you, and the restore container (your UID, files owned by
   the image user) fails with `EACCES` on `/app/package.json` (found in the
   R1 rehearsal).

```bash
DRILL_PARENT=<operator-home>/tmp/scopesigma-d081-drills
DRILL_TREE="$DRILL_PARENT/d081-$(date -u +%Y%m%dt%H%M%S)"
if mkdir -p -- "$DRILL_PARENT" && (umask 022 && git -C "$TOOLING" worktree add --detach "$DRILL_TREE" "$DEPLOYED" </dev/null); then
  test -x "$DRILL_TREE/scripts/ops/restore-drill.sh" \
    || echo 'STOP: deployed revision lacks executable restore-drill.sh; ask the technical owner to deploy this change.'
  if test -x "$DRILL_TREE/scripts/ops/restore-drill.sh" && cd "$DRILL_TREE"; then
    if scripts/isolated-dev-env.sh init </dev/null; then
      DRILL_PROJECT=$(awk -F= '$1=="COMPOSE_PROJECT_NAME"{print $2}' .env)
      if [[ "$DRILL_PROJECT" =~ ^scopesigma-dev-[a-z0-9-]+$ ]]; then
        flock -w 7200 <operator-home>/tmp/scopesigma-gate.lock \
          scripts/ops/restore-drill.sh prepare </dev/null \
          || echo 'STOP: prepare failed; retain output and resolve the reported guard/build failure.'
      else
        echo 'STOP: unexpected drill project; ask the technical owner.'
      fi
    else
      echo 'STOP: isolated initialization failed; retain output and resolve it before preparation.'
    fi
  fi
else
  echo 'STOP: cannot create the drill worktree; check revision/path and ask the technical owner.'
fi
# Expected: PREPARE PASS and this project's operations and pilot image names.
```

5. **Restore and run automated checks, retaining inspection for the human check.**
   Keep the medium writable and attached until the script has stored the receipt
   and drill record there. `drill` requires the prepared images; if missing, stop and
   run `prepare` first. It does not build implicitly. It restores a fresh target and
   selects an unused loopback port in 3400–3499.

```bash
flock -w 7200 <operator-home>/tmp/scopesigma-gate.lock \
  scripts/ops/restore-drill.sh drill "$MEDIUM_ARCHIVE" --keep-inspection </dev/null \
  || echo 'STOP: drill failed; retain artifacts/output and ask the technical owner.'
# Expected: counts, Evidence: <drill-folder>, Human browser check: PENDING,
# Inspection URL, exact Stop command, and final DRILL PASS with exit 0.
```

   `--rehearsal` permits same-device rehearsal copies and prints
   **DRILL PASS (REHEARSAL ONLY — not L-5 evidence)**; that never completes L-5.
   Without `--keep-inspection`, or with `--skip-app-check`, the final line says
   **DRILL PASS (AUTOMATED ONLY — human browser check not done; not L-5 evidence)**.
   Only a kept inspection without rehearsal gets plain `DRILL PASS` and a pending
   human check. Neither automated-only nor rehearsal success completes L-5. On `DRILL FAIL`, non-zero exit, missing
   evidence or mismatch: stop, retain artifacts and logs, and ask the technical
   owner to inspect the failing step. Never overwrite a backup, repair metadata,
   or drop a failed target. Each retry creates a new target and working folder.

6. **Perform the mandatory human browser check.** On the Dell desktop, open the
   printed loopback URL. From a laptop, open a second terminal and forward the
   actual printed port (replace `<port>`, `<operator-user>` and `<site-host>`):

```text
ssh -N -L <port>:127.0.0.1:<port> <operator-user>@<site-host>
```

   Keep that SSH session open and open `http://127.0.0.1:<port>` on the laptop.
   Stay in **View**. Check the project list, open one matching baseline pair in
   the **Baselines** tab, confirm exact reconciliation, and download/open its
   comparison report. Record the project, baseline pair, metric, reconciliation
   and report outcome privately. All must pass before L-5 can be ticked.
   The script records `humanCheck: PENDING`; HTTP probes never claim this human work.
   Back in the original Dell terminal, use the printed exact stop command (substitute
   the actual `Evidence:` folder below). It verifies the container ID, drill label,
   project and working directory and removes only that retained inspection.

```bash
RETRIEVED="$DRILL_TREE/reports/private/backups/d081-drill-<actual-stamp>"
scripts/ops/restore-drill.sh stop-inspection "$RETRIEVED" </dev/null \
  || echo 'STOP: inspection removal refused/failed; retain its name and ask the technical owner.'
# Expected: STOP INSPECTION PASS. Keep the owner's browser result with the evidence.
```

7. **Record, fill L-6 and clean up.** Keep the medium archive, `SHA256SUMS`,
   `copy-record.json`, new receipt and drill record. Privately record operator,
   custodian, source revision, all hashes, exact target, step times, complete attended
   duration, destination/protection and the mandatory human-check result. Put sanitized
   references in authorization §3 and M7_RELEASE_ACCEPTANCE.md;
   confirm [the recorded L-6 fields](../M7_BACKUP_POLICY.md#owner-decisions-to-record).

   `destroy` removes the drill project's containers, volumes and local images,
   including its databases. The block removes the exact separately prepared
   `<project>-pilot:latest` image only if it remains, and stops if Docker cannot be queried.
   Retrieved files remain until you delete that exact folder. Keep the medium copy
   and evidence. D-132 / ADR-072 accepts the connected, unencrypted USB under owner
   custody for the interim arrangement; use stronger separate storage when approved.

```bash
if cd "$DRILL_TREE" && [[ "$DRILL_PROJECT" =~ ^scopesigma-dev-[a-z0-9-]+$ ]] && \
    [[ "$DRILL_PROJECT" == "$(awk -F= '$1=="COMPOSE_PROJECT_NAME"{print $2}' .env)" ]]; then
  if flock -w 7200 <operator-home>/tmp/scopesigma-gate.lock scripts/isolated-dev-env.sh destroy </dev/null; then
    if PILOT_LEFT=$(env -i PATH="$PATH" HOME="$HOME" DOCKER_CONTEXT=default \
        docker image ls -q -- "$DRILL_PROJECT-pilot:latest" </dev/null); then
      if [[ -n "$PILOT_LEFT" ]]; then
        flock -w 7200 <operator-home>/tmp/scopesigma-gate.lock \
          env -i PATH="$PATH" HOME="$HOME" DOCKER_CONTEXT=default \
          docker image rm -- "$DRILL_PROJECT-pilot:latest" </dev/null \
          || echo 'STOP: pilot image removal failed; retain the exact image name for the technical owner.'
      fi
      if [[ "$RETRIEVED" == "$DRILL_TREE"/reports/private/backups/d081-drill-* ]] && test -d "$RETRIEVED"; then
        ls -ld -- "$RETRIEVED" && rm -r -- "$RETRIEVED" \
          || echo 'STOP: retrieved-folder cleanup failed; retain its path and report it.'
      else
        echo 'STOP: unexpected retrieved-folder path; delete nothing and ask the technical owner.'
      fi
    else
      echo 'STOP: cannot query Docker images; retain everything and ask the technical owner.'
    fi
  else
    echo 'STOP: destroy failed/refused; retain output and do not continue cleanup.'
  fi
else
  echo 'STOP: drill directory/project mismatch; delete nothing and ask the technical owner.'
fi
```

Verify every subsequent off-device copy by checksum. Repeat the full drill weekly
and after material schema/runtime changes. This same-host drill does not establish
replacement-host recovery time and does not authorize pilot start or a live restore.

## L-6 — Backup policy confirmation

Confirm the [backup policy fields](../M7_BACKUP_POLICY.md#owner-decisions-to-record)
for this installation before launch. Record the operator, coverage rule, loss/recovery
objectives, medium protection and retention decision privately. A successful rehearsal
does not authorize the pilot or a live restore.

## L-7 — Project list clean-up

Review the current project list with the owner. Keep real project names, visibility
history, purge receipts and dated dispositions in the private pilot record. Do not infer
permission for a live write from this reusable checklist.

**Hide** (approved by the owner for the nine `TOUR-*` projects; deletes nothing; can be
undone with **Unhide**). Hiding writes one visibility event, so this is a live write the
owner makes or approves:

1. Open the avatar menu → **Your name** and save your name if this browser has none.
2. Select the project in the project switcher. Click **Viewing** in the app bar to switch to **Editing**.
3. Open the project switcher → **Hide from project list…**, then **Hide project** in
   the dialog. Expect the **Hidden** tag on the switcher and in the status bar (D-137; before it,
   the heading showed **Hidden from project list**). The project stays selected (marked
   hidden) until you switch to another project; after that it is listed only when **Show
   hidden projects** is on in the switcher.
4. Switch back to **Viewing**. Repeat for each project.

**Purge** (optional, irreversible in the working database; a destructive action that needs
your approval at the time). Only hidden projects can be purged.

1. Optionally choose **Export ▾ → Project file (.json)** in the grid toolbar on the
   **Scope** or **Estimates** tab first, if you may want the project later (it can be
   imported as a new project).
2. Enable super admin once, following [11_OPERATIONS_BACKUP_AND_SECURITY.md "Super admin
   password"](../../11_OPERATIONS_BACKUP_AND_SECURITY.md#super-admin-password-install-time-adr-053):
   generate the hash privately with
   `docker compose --profile tools run --rm --no-deps --pull never operations pnpm admin:password hash`
   (`--pull never` follows the live rule in RECOVERY_RUNBOOK),
   put the printed `SCOPESIGMA_ADMIN_PASSWORD_HASH=…` line in the live `.env`, run that
   section's purge-login check, then recreate the runtime with
   `docker compose up -d --no-deps --no-build --pull never pilot`. Confirm the private `.env` has the reviewed purge-login settings (D-107).
3. Choose **Help (?) → About ScopeΣ → Super admin** (shown only once enabled), enter the
   password and set **Your name**.
4. Choose the hidden project, review its counters and baselines, type its exact code and
   confirm. Each purge first takes and verifies a full backup, then deletes the project.
   Check the **Purge log** afterwards. Pre-purge backups are kept. A mistaken purge is
   recovered with "Recover an accidentally purged project" in RECOVERY_RUNBOOK.
5. Click **Leave super admin** when done.


## L-8 — Platform and exposure check

Confirm the approved trusted-LAN and private-tailnet boundary before launch.
Any admitted device can read/edit all projects and download an all-project backup;
there is no application authentication. The owner performs and records both checks:

1. From a device **outside both approved paths** (guest Wi-Fi, or a phone on mobile data
   with Tailscale disconnected), open `https://<site-host>/`; it must **not load**.
   Record date, device, network/Tailscale state, address and observed result.
2. From an **admitted tailnet device**, open the approved private Tailscale address
   `https://<tailnet-host>`; it **must load**. Record date, device,
   address and observed result.

Repeat both checks after a network change. An unexpected outside load requires
stopping and investigating exposure under the pilot stop rules. Automated host probes
do not substitute for the owner's client-device checks.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).

Site-specific values for the production installation are kept in the private site record (SITE_PRIVATE.md in the private repository)
