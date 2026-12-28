# ADR-072 — Connected USB as the interim pilot backup destination

Status: Accepted by the owner on 2026-11-05. Decision D-132.
Amends the storage/protection arrangement in D-065 / ADR-032 and the operational
interpretation of D-081; retains verified copying and restore evidence.

## Context

The owner completed a Windows browser backup download, checksum-matched transfer,
verified copy to a separate USB device, unmount/remount retrieval, isolated restore
at deployed revision `3830a84`, and human baseline/report inspection. Automated and
human checks passed. The recovery environment was subsequently destroyed; evidence
is retained. See the record.

The owner was offered protected separate storage (recommended), the existing
connected unencrypted USB as an explicit interim pilot exception (Option B), or
continuing development while deferring the pilot-storage decision. They chose
Option B and stated stronger security can be added when the application is feature
complete. This is not a declaration that the application is feature complete.

## Decision

1. Accept the existing 64 GB exFAT USB, kept attached to the Dell and writable by
   all local users, as the interim development and pilot backup destination under
   the owner's custody. Encryption and disconnected storage are not required to
   close this interim storage choice. Revisit protection when the application is
   feature complete; no security implementation is authorized or scheduled here.
2. The owner accepts that local users can read/modify/delete all-project backups,
   and an incident affecting the Dell may also affect the attached USB. The tested
   separate-device copy is not described as offline or host-loss protection.
3. Retain Policy A: attended checkpoints before first use, after each session and
   at most four hours apart during active work, before material changes, verified
   copying, weekly/material-change restore exercises, and pilot plus 30 days minimum
   retention. No automatic deletion or scheduler is authorized.
4. Record the separately approved Action A coverage rule: owner operates backups;
   pause pilot edits whenever the owner cannot maintain required verified checkpoints.
   No alternate is assigned. Action A is not the unselected protected-storage Option A.
5. The owner also approved recovery-host Option A: if the Dell is unavailable, pause
   work and recover after its repair or replacement. No standby machine is required
   for this interim arrangement. Downtime depends on repair/replacement; the existing
   eight-working-hour target remains an objective, not a verified guarantee.
6. The technical USB copy/restore and human inspection have passed. Pilot launch and
   final V0 acceptance remain separate. Do not infer a replacement-host test or live
   cutover from the recovery-host decision.

## Consequences

No formatting, encryption, remount, new service or runtime change follows from this
record. The existing USB archive and evidence are preserved. This bounded storage
exception does not defer unrelated defect fixes or waive the remaining pilot gates.
