# M7 backup operating policy

**Status: Policy A, responsible owner and owner-only coverage APPROVED. USB restore
and human inspection passed 2026-11-05. Connected, unencrypted USB accepted for the
interim arrangement under D-132 / ADR-072, confirmed for V0 release use by D-141
on 2026-11-07. Owner approved pausing work until the Dell is
repaired or replaced if unavailable; no standby host or guaranteed recovery time.**

**V0 applicability confirmed, 2026-11-07 (the owner, D-141):** all recorded Policy A
values apply to V0 release use unchanged, except retention: **all completed pairs and
receipts are kept; no deletion authorized until a later retention decision**. The
D-132 connected, unencrypted-USB exception remains in force. Owner operates checkpoints
and pauses edits when unable to cover. This confirms policy only; no V0 release or
pilot approval, replacement-host proof or automatic schedule follows.
Owner answers.

**USB evidence update, 2026-11-05:** the owner selected a 64 GB exFAT USB for development,
kept connected to the Dell and mounted read/write for all local users. Copy verification,
unmount/remount retrieval, isolated restore at deployed revision `3830a84`, and the owner's
browser/report checks passed. The owner confirmed cleanup of the isolated containers,
volumes and images; private evidence and the worktree remain. This establishes the tested
USB recovery path, not encryption, offline protection, replacement-host recovery or pilot
approval. See the guided recovery record.

The owner explicitly approved **Action A**: they operate backups; pause edits when
they cannot maintain the required verified checkpoints. No alternate or automatic schedule
is assigned. Earlier dated deferrals below describe the historical arrangement; the current
owner table and this update take precedence.

**Storage Option B approved 2026-11-05:** accept that same connected, unencrypted USB,
writable by all local users, for the interim pilot under owner custody. Local-user
access/deletion and incidents affecting both Dell and USB are accepted limitations.
Stronger protection is deferred until the application is feature complete, not declared
complete by this decision. [D-132 / ADR-072](../adr/ADR-072-connected-usb-interim-pilot-backups.md)
records the exception; no repeat storage approval is needed for this accepted scope.

**Amendment, 2026-10-17 (D-081):** a verified off-device copy — matching checksums for the
dump and metadata, then a passing restore drill from that copy — is required before pilot
approval (ULL-46). With D-068 a trusted-LAN browser can download a backup to its own device;
it counts as off-device only after that verification.
The user approved Policy A (D-064), then appointed themselves as responsible person
and requested local/downloaded backups as sufficient for now. D-065 /
[ADR-032](../adr/ADR-032-interim-local-backups-and-owner.md) records that interim exception.
The verified local recovery tools are documented in [RECOVERY_RUNBOOK.md](RECOVERY_RUNBOOK.md).
No unattended schedule, automatic deletion or pilot launch follows from this policy.
At that time, destination selection was deferred. The 2026-11-05 decision and
evidence above supersede that deferral for the accepted interim USB arrangement.

**Owner instruction, 2026-10-31:** write and rehearse the Dell live-recovery
procedure then; decide the off-device location later. D-081 was still an open pilot
gate at that date. The isolated recovery rehearsal
proves local database cutover and rollback only, not recovery after device loss.

The owner subsequently authorized a one-time Git-delivered Linux checkpoint under
[ADR-034](../adr/ADR-034-git-delivered-linux-handoff.md). Its selected database, inputs
and evidence may be stored in this private repository. This exception supersedes
the outside-Git rule below only for that package; it did not establish routine
backup coverage. See the [Linux continuation guide](../archive/LINUX_CONTINUATION.md).

## Concrete options

| Decision | A — Attended checkpoints (APPROVED for pilot and V0 use) | B — Frequent routine protection (not selected) |
|---|---|---|
| Capture and verification | Before first use, after every session, and at most four hours apart during active work; verify artifacts and USB copies under D-132; stronger storage protection deferred | Before first use, every two hours during use, and after every session |
| Changes to the runtime or schema | Complete a checkpoint before the change; verify recovery again after material changes | Same |
| Maximum acceptable loss | At most four hours of active work | At most two hours of pilot work |
| Recovery target | Usable recovered application within eight working hours | Usable recovered application within four working hours |
| Retention | All completed pairs and receipts are kept; no deletion authorized until a later retention decision | Every completed pair and receipt through the pilot plus 90 days |
| Execution | Named operator performs and records checkpoints; no unattended schedule | Attended checkpoints initially; any later schedule needs an agreed host, times, failure handling and authorization |
| Restore exercises | Weekly during pilot/V0 use and after material schema/runtime changes; first USB retrieval/restore and human check passed 2026-11-05 | First off-device copy before launch, weekly during pilot, and after material changes |

Policy A's targets are approved objectives, not guarantees established by the earlier local restore.
Owner availability is covered by the approved pause rule. Recovery-host Option A
accepts waiting for Dell repair/replacement; no standby or fixed repair time is established.
During the interim arrangement, measure local backup age from the snapshot capture
time of the latest verified local artifact. This does not establish protection or
the stated recovery objectives for loss of the same device. When independent
storage resumes, measure from the latest independently stored verified copy.
Start checkpoints early enough to complete capture and
verification before that window expires. At the start of a session, establish a
current checkpoint before new work if the previous one is outside that window.

All completed pairs and receipts are kept; no deletion authorized until a later retention decision
(D-141, 2026-11-07). There is no automatic pruning. Keep older, failed and partial artifacts until the
user approves an exact cleanup scope. Check capacity before each checkpoint.

## Owner decisions to record

| Field | Agreed value |
|---|---|
| Policy A, B, or amended values | Policy A approved 2026-10-03; the owner confirmed recorded values for V0 release use on 2026-11-07 (D-141), with retention wording below; D-132 exception stays in force |
| Responsible backup and recovery owner | The requesting project owner, self-appointed on 2026-10-03 (LOCAL_UNVERIFIED) |
| Alternate / cover when unavailable | APPROVED 2026-11-05, Action A; confirmed for V0 use 2026-11-07 (D-141): owner operates backups; pause edits when the owner cannot maintain required verified checkpoints. No alternate assigned |
| Off-device destination and custodian | APPROVED 2026-11-05, storage Option B / D-132: tested 64 GB USB stays connected to Dell; requesting owner is custodian |
| Access and protection | APPROVED interim exception D-132: exFAT, unencrypted, read/write for all local users; no encryption key applies. Stronger storage protection deferred until feature complete |
| Frequency and operating hours | Before first use, after each session and at most four hours apart during active work; owner attends checkpoints; approved pause rule applies when unavailable |
| Retention | All completed pairs and receipts are kept; no deletion authorized until a later retention decision (the owner, 2026-11-07, D-141) |
| Acceptable data loss | At most four hours of active work; confirmed for V0 use 2026-11-07 (D-141) |
| Recovery target and available recovery host | APPROVED 2026-11-05, recovery-host Option A: pause work if Dell unavailable; recover after repair or replacement. No standby required. Eight working hours remains an objective, not a verified guarantee; downtime depends on repair/replacement |
| Failure reporting route | Responsible project owner reviews reported failures; no automated notification channel installed |
| Approval date and approving owner | Policy A/owner approved 2026-10-03; coverage, interim USB storage and repair/replacement recovery approved 2026-11-05 (D-132 / ADR-072). the owner confirmed all recorded values for V0 release use, with revised retention, on 2026-11-07 (D-141 / owner answers) |

Practical destination choices are an existing approved NAS/server on another
device, or encrypted removable storage held separately from this computer.
A second directory, partition or Docker volume on this computer is insufficient.
The destination must permit retrieving both files and the keys/credentials after
loss of the working host. Confirm access, capacity and confidentiality before any
copy. No destination is inferred from an installed sync application or drive name.

## Owner responsibilities and deferred destination guidance

The accountable owner is the user directing this pilot, by explicit approval.
An existing IT administrator may assist with recovery if later nominated. The owner
ensures checkpoints complete, checks failures, can retrieve retained artifacts
including the verified USB copy, and
coordinates recovery within the target. Codex can assist with execution and checks
but does not provide unattended operational cover. On 2026-11-05 the owner approved
Action A: pause edits when they cannot maintain the required verified checkpoints (confirmed for V0 use by D-141).
No alternate is assigned.

When the owner resumes off-device arrangements, prefer an existing
organization-approved, IT-managed backup share on another
physical device. Ask its custodian for a dedicated ScopeΣ folder, restricted
access, independent recovery/version protection and no automatic expiry that would
violate Policy A. Record the actual network path privately and prove retrieval.

If no managed share exists, an encrypted external SSD/USB drive is a practical
attended-pilot option. Copy and verify each pair, disconnect the drive after use,
and store it separately from the computer; retain the recovery key in an approved
location accessible if this PC is lost. It requires the owner to connect it for
each checkpoint. Offline encrypted backups and tested recovery follow
[CISA backup guidance](https://www.cisa.gov/stopransomware/ransomware-guide).

At the M7 checkpoint (2026-10-03) the latest complete dump plus metadata was about
0.72 MB; capacity is currently modest, but must be monitored as the database grows. No hardware purchase or exact
storage path is assumed. A drive letter alone does not establish independence.

## Attended Download backup checkpoint

**Activation recorded 2026-10-03:** the control is active on the existing application
at `http://127.0.0.1:3000/`. Fresh verification
includes actual built/live downloads at both target widths and separate-instance
restore of the exact downloaded live pair, matching 36 tables, seven baselines and
25 comparison reports. Subsequent source delivery and the final handoff checkpoint
are recorded in the Git handoff. These automated
checks establish the local workflow; the owner must still save and record each
attended checkpoint and verify its copy to the D-132 interim USB destination. No
pilot launch or final release approval is implied.

The user authorized the application button under D-066 /
[ADR-033](../adr/ADR-033-browser-database-backup-download.md). It creates a new archive
containing the database dump and matching metadata for **all projects**. The
download goes to the connecting browser's device. A completed download does not
establish that the device is physically independent of the application host.

**Starting state:** the intended Dell ScopeΣ instance is healthy at
`https://<site-host>/`, Docker is running, no migration is in progress, and the
owner has enough private storage for a new archive. Save any changes intended for
this checkpoint and close the item editor; unsaved changes are excluded. The
selected project and workspace view do not limit the backup. Allow approximately
2–5 minutes for creation, download and checking at the current pilot scale; record
actual elapsed time rather than treating this estimate as a guarantee.

1. In the **top application header**, right of the **PROJECT** selector (left of
   **Guided tour**), click **Download backup**. **Expected:** a dialog explains the all-project scope,
   exclusion of unsaved edits and same-device storage limitation. Existing filters,
   selected item and Edit/View mode remain unchanged.
2. In the dialog's **bottom-right corner**, click **Create and download backup**.
   Keep the window open. **Expected:** **Creating a fresh backup…** appears and the
   action cannot be submitted again while capture is running. No earlier archive
   is substituted if the new capture fails.
3. When **Download started.** appears, open the browser's downloads list. Confirm
   the new `.tar.gz` file completed, and retain it in a private location under its
   unique filename. Never replace an older archive. **Expected:** the complete
   archive is present on the browser device. The application's notice alone is not
   evidence that the browser finished saving it.
4. Follow **Prepare a downloaded archive for verification or restore** in
   [RECOVERY_RUNBOOK.md](RECOVERY_RUNBOOK.md). Extract into a new empty private
   folder, retain both files and verify the dump's SHA-256 and size against its
   matching metadata. Record capture/download times, archive filename and hash,
   dump/metadata hashes, operator and private storage reference in the checkpoint
   log. Use the metadata's `createdAt` (UTC backup-start time, also in the dump
   filename) as the snapshot capture time; it is slightly early, so the age is conservative. **Expected:** the pair matches and the snapshot age satisfies Policy A.
5. Click **Close** at the bottom of the backup dialog. **Expected:** focus returns
   to **Download backup**, with the prior project, view, filters and selection
   preserved. Continue weekly and material-change restore drills on fresh targets
   using the recovery runbook; a routine download does not by itself prove recovery.

**Failure reporting:** record the numbered step, time, visible error or browser
download failure, last verified checkpoint and a private diagnostic reference.
For **Another backup is being created**, wait for that capture to finish before
using **Try again**. For any other failure, preserve existing files, resolve the
cause and retry into new filenames. Report the result to the responsible owner.
Pause consequential edits if the four-hour loss window is exceeded or recovery
cannot be trusted. Do not include credentials or source data in Git or public logs.

D-132 / ADR-072 accepts the connected, unencrypted USB as the interim destination.
After each attended checkpoint, copy the verified archive to that USB and verify
its checksum there; record the copy and storage reference privately. A local download
alone does not complete this checkpoint. Stronger protected/disconnected storage is
deferred until feature completeness. No unattended schedule or automatic pruning is installed.

## Procedure for the approved interim USB storage

Retain the dump and matching metadata together in the archive. Record capture age,
copy verification and location privately. Do not claim that the attached USB protects
against a host-wide incident. Continue weekly/material-change restore drills on fresh
targets; the first owner-guided USB drill and human check passed on 2026-11-05.

For the owner-run copy and first restore, follow the single scripted procedure in
[launch checklist L-5](pilot/launch-checklist.md#l-5--d-081-off-device-copy-and-restore-drill)
using `scripts/ops/restore-drill.sh copy`, `prepare` and `drill --keep-inspection`. It retains the downloaded archive,
checks all three file hashes, reuses `pnpm db:restore`, probes the recovered app in
an isolated linked worktree, and stores the receipt beside the medium copy. The mandatory human browser check
follows before `stop-inspection`; automated HTTP checks alone do not satisfy L-5.
Record the complete attended duration including preparation/retrieval; same-device
rehearsals do not satisfy independent storage or replacement-host recovery.

Policy A verifies every completed USB copy by checksum, with a
full restore of the first retrieved pair before launch, then weekly during the
pilot, during V0 use and after material schema/runtime changes. Subsequent checkpoints do not
each require a full restore. Destination selection and the first USB drill passed
on 2026-11-05 under D-132; ongoing checkpoints and periodic drills remain required.

On failure, record step, time, last protected snapshot, expected/actual result and
private diagnostic reference. Preserve artifacts. Retry into new filenames/targets
after resolving the cause. If the accepted loss window is exceeded or recovery
cannot be trusted, pause consequential edits and contact the named owner.
Do not bypass refusal checks, overwrite a database or delete failed outputs.

## What the existing tools cover

The tools provide consistent PostgreSQL dumps, matching manifests, checksums,
fresh-target restore and exact stored-history verification (derived report hashes
are capture-time diagnostics; see RECOVERY_RUNBOOK). The attended
`scripts/ops/restore-drill.sh copy` command provides a verified copy to
an owner-selected medium. The tools do not select or mount that medium, or provide
storage encryption, a scheduler, retry alerts, retention
pruning or recovery to an arbitrary point between dumps. Those arrangements need
an accountable operator and approved storage policy.

Database dumps do not contain the source checkout, application images, original
workbooks or secret configuration. The owner must retain the matching release and
migrations and arrange protected recovery of required configuration/keys. Preserve
source workbooks separately and read-only. Do not place secrets or source-bearing
evidence in Git.

## Evidence required to close the operating gate

A fresh local checkpoint
was captured and artifact-validated on 2026-10-03 while owner decisions remained
pending. That historical checkpoint is local-only. On 2026-11-05 a new checkpoint
was copied to the approved USB, retrieved after remount, restored and inspected
by the owner (evidence).
D-132 records the accepted interim storage, coverage and recovery-host choices.
Machine restore timings are recorded; complete attended duration and replacement-host
recovery remain unproven. Ongoing Policy A operation must still be evidenced.

- Approved values for every required owner/policy field above.
- A completed off-device checkpoint with matching hashes for both files.
- Retrieval from that destination and a fresh-target PASS receipt plus browser check.
- Measured recovery duration, host limitations and owner acceptance of any gap.
- An operator checklist in use, or a separately authorized and verified schedule.
- Sanitized references in M7_RELEASE_ACCEPTANCE.md;
  detailed storage locations, logs, dumps and receipts remain private.

Approval of this policy does not approve a final V0 release. The platform and
release decisions remain separate.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).

Site-specific values for the production installation are kept in the private site record (SITE_PRIVATE.md in the private repository)
