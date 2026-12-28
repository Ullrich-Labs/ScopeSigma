# ADR-032 — Interim local backups and accountable owner

**Status:** Accepted user direction on 2026-10-03; off-device evidence deferred.

**Amended 2026-10-17 by D-081:** a verified off-device copy (matching checksums for the
dump and metadata, plus a passing restore drill from that copy) is a condition of pilot
approval (ULL-46). Until then the interim arrangement below applies. Statements below that
assume loopback-only access are superseded by D-079 / ADR-039; with D-068 a trusted-LAN
browser can download a backup to its own, physically separate device.

**Amended 2026-11-05 by D-132 / [ADR-072](ADR-072-connected-usb-interim-pilot-backups.md):** the owner accepts the
tested connected, unencrypted USB as the interim pilot destination and approves owner-only
coverage with a pause rule. Stronger storage protection is deferred until feature completeness.
Earlier destination/coverage deferrals below are historical; pilot launch remains separate.

## Context

Policy A was approved under D-064. The user subsequently accepted personal
responsibility for backup/recovery and asked to skip the independent destination
for now, suggesting a download to the connecting device as sufficient.

The current application is accessed at loopback. A downloaded or copied database
dump is a recovery artifact, but its physical independence depends on where it is
stored. A copy on the database host cannot protect against losing that host.

## Decision

- The requesting project owner is the responsible backup and recovery person,
  by their explicit self-appointment. Attribution remains LOCAL_UNVERIFIED.
- Independent off-device destination selection and its retrieval/restore proof
  are **DEFERRED BY OWNER**, not satisfied or marked PASS.
- Local/downloadable dump and matching metadata are the interim arrangement.
  Policy A's attended cadence and minimum retention remain; no unattended schedule
  or automatic deletion is authorized.
- A downloaded copy is not labelled off-device until the receiving device/storage
  is known to be physically independent and the transferred pair is verified.
- No application download endpoint/button is authorized merely by this storage
  decision. Delivery through existing tools and any requested UI change are distinct.

Subsequent clarification: the user explicitly requested a Download Backup button
inside ScopeDelta. D-066 / [ADR-033](ADR-033-browser-database-backup-download.md)
records that implementation authorization separately from this storage deferral.

## Limits and follow-up

The local arrangement supports recovery only while the backup remains available.
The four-hour work-loss and eight-working-hour recovery objectives are not proven
for loss of the sole device; no device-loss recovery guarantee is made. Revisit the
independent destination at the bounded pilot review, or earlier if the data becomes
operationally irreplaceable. Preserve the existing fallback/source material.

This is an explicit interim operating exception, not final V0 release approval.
The release package must show the deferred requirement and obtain owner approval
of the exact pilot/release scope separately. No project data, historical test
manifest, schema or calculator behavior changes. No backup was transferred merely
by recording this decision. Alternate coverage remains unassigned.
