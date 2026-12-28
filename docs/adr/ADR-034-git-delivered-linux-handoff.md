# ADR-034 — Git-delivered Linux handoff

**Status:** Accepted by explicit user direction, 2026-10-03.

## Context and authorization

The owner rejected a separate private transfer and explicitly requested that the
handoff archive and checksum be included in the existing Git repository. The
repository `Ullrich-Labs/ScopeSigma` was confirmed private before this delivery.
This supersedes the earlier outside-Git requirement for this selected checkpoint.

## Decision before packaging

- Commit a curated `handoff/ScopeDelta-handoff-20261003.tar.gz` and checksum. Retain
  the verified database snapshot, original inputs, prior backup/evidence files and
  useful scratch files from the prepared handoff, preserving their content.
- Exclude the runtime credential file and nested Git bundle. The checked-in
  `.env.example` supplies local development settings; restoring to a new Linux
  database provisions its application login using the destination's settings.
  Git already delivers the application and history. No secret transfer is needed.
- Check the selected files for credentials before publication, verify every
  archived checksum and the existing database-pair fingerprint, and verify the
  pushed artifact can be obtained through Git. Record inclusions/exclusions.
- Keep the package outside application/container build inputs. Existing ignored
  working directories and routine backup behavior are unchanged. Preserve the
  original local handoff archive and all backups.
- Update the Linux guide so clone/pull supplies the handoff. Separate manual file
  transfer is no longer a prerequisite. Existing historical delivery records are
  retained and explicitly superseded for transport by this decision.

## Boundaries

Repository readers will receive the selected database, workbook and evidence.
The user authorized that distribution in the existing private repository; this
does not authorize changing repository visibility or uploading credentials.
The Git copy is a portable checkpoint, not automatic database synchronization,
a recurring backup schedule or proof of startup on the actual Linux computer.
Pilot launch, final V0 acceptance and platform verification remain separate.
