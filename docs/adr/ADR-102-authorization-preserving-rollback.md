# ADR-102 — Authorization-preserving rollback and access shutdown

- **Status** Accepted by the owner on 2026-11-25. D-193. #619 approval

## Context

[ADR-043 decision 2](ADR-043-standing-approval-for-task-completion-and-environment-cleanup.md#decision)
restores the previous images and environment after a failed probe. Once the
Entra cutover starts, that restore could expose project data without sign-in.
[ADR-068 decision 8](ADR-068-sign-in-and-roles.md#decision-proposed), accepted by
[ADR-099](ADR-099-sign-in-and-project-access.md#decision), calls for a rollback
rule that keeps authorization enforced.

## Decision

1. Latch the cutover immediately before installing the prepared Entra
   environment under the ship lock. The private host state records the
   approved cutover images and the location of the private environment
   snapshots. A running Entra container, an Entra user row or a System admin
   grant activates the guard if the file is lost. The scripts preserve the latch.
2. A failed deployment may restore the last verified enforcing revision,
   image IDs and configuration. A failure before the switch leaves a healthy
   matching runtime running. After a passed deployment, a manual rollback or
   failed completion probe may restore the recorded enforcing predecessor only
   while the current images and private environment still match the last
   verified runtime. Both paths verify the restored runtime and require database
   compatibility within the image-only migration boundary. A database restore
   requires separate owner approval.
3. If no eligible target exists or rollback verification fails, stop the app,
   record its image IDs, remove its container and verify that the runtime port
   and proxy no longer serve it. An interrupted cutover uses the approved
   private snapshots to install Entra settings for any subsequent start. If
   those inputs cannot be verified, quarantine the old environment in a private
   snapshot and leave Compose unable to start. Report successful shutdown only
   after verifying Entra settings, the stopped revision and image IDs. Keep
   ingress closed and recover by deploying forward to an enforcing runtime.
4. Verify image IDs, revision, mode, release label, migrations and project
   counters from operator-side evidence. Use health for readiness and probe
   signed-out refusal directly and through the proxy. Record signed-in
   authorization checks manually before opening work-user access.
5. Supply sign-in changes explicitly as a private `--env-target`. The deploy
   validates the allowed keys and records their names, snapshot locations and
   whether a secret is present. Private snapshots hold the values. Build and
   deploy check evidence-directory reuse before writing records, including dry runs.
6. Unprotected-local deploys and rollbacks retain their local smoke checks and
   ordinary restore procedure.
7. Returning to unprotected-local after cutover requires a separate owner
   decision and procedure.

## Consequences

A failed first cutover can cause downtime. Back up the private latch and
environment snapshots with the deployment evidence so the operator can recover
the last verified state. Use the [Entra go-live runbook](../operations/SIGN_IN_GO_LIVE.md)
for isolated rehearsal and signed-in verification.

## Alternatives considered

- Restoring the unprotected runtime before closing the proxy creates an
  exposure window.
- Scripted signed-in probes would require a test credential or a bypass in the
  served environment.
- Scripted proxy reconfiguration would depend on host configuration outside
  the repository. Stopping and verifying the app works through the existing
  deployment controls.
