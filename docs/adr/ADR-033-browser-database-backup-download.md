# ADR-033 — Browser download of a fresh database backup

**Status:** Implemented, locally verified and activated within user-authorized M7,

**Amended 2026-10-17 by D-068 / [ADR-035](ADR-035-explicit-request-host-validation.md):** the route accepts a
present Host on the exact `SCOPEDELTA_ALLOWED_HOSTS` allowlist instead of loopback names
only. All other guards below are unchanged.
2026-10-03; subsequent delivery recorded in
the Git handoff, final release approval separate.

## Filename amendment — 2026-10-30 (D-088)

D-088 names browser-downloaded archives
`ScopeDelta-[<label>-]YYYY-MM-DD-HHMM-<suffix>.tar.gz`. The optional
`SCOPEDELTA_BACKUP_LABEL` is validated as 1–32 ASCII letters, digits or hyphens;
`SCOPEDELTA_TIME_ZONE` is an IANA zone, default UTC. Invalid configuration fails
closed before capture. The suffix derives from the backup UUIDv7; archive creation
remains exclusive and cannot replace an existing file. Full UUID identity stays in
the unchanged dump basename and metadata inside the archive. This amends naming
only; all-project capture, permissions, storage and recovery boundaries are unchanged.

## Authorization and purpose

The user explicitly selected **Add a Download Backup button in ScopeDelta** after
appointing themselves backup owner and deferring independent storage under ADR-032.
Provide a fresh recoverable database snapshot on demand, including its matching
metadata, to the connecting browser. This remains M7 backup usability work.

## Decision before implementation

- Add an application-wide Download backup control. It explains that all projects,
  saved history and baselines are included; unsaved edits are excluded. Explicit
  creation/download starts a fresh capture, with progress and actionable errors.
- Reuse the existing PostgreSQL snapshot/manifest/checksum recovery code through
  an application service and a Node POST route. Never silently serve an old backup
  after a new capture fails. Package the exact dump and matching metadata together.
- Use the existing restricted application database connection. Add only SELECT on
  the scaffold/migration bookkeeping tables and migration ID sequence, and schema
  USAGE for migration metadata. Do not grant migration/history writes, sequence
  modification, ownership, administrative privileges or role inheritance.
- Supply matching PostgreSQL 18 clients and archive tooling in supported container
  images. No host database tooling, Docker socket, separate service, queue, new
  database role or administrator connection is introduced into the application.
- Retain generated files privately with unique names and no overwrite/pruning.
  Permit only one capture at a time, reject cross-origin browser requests, use
  server-chosen paths/names and return no-store attachments with sanitized failures.
- Keep database and archive operations outside pure domain modules and route
  handlers. Preserve project/view/filter/selection/editing state in the UI.
- Record source identity honestly; missing runtime provenance remains explicitly
  UNRECORDED/UNKNOWN, never an invented commit or clean-tree claim.

## Verification and limits

Verify fresh restricted-role capture, archive contents/checksums, clean restore on
the separate recovery instance, permission denials, concurrent capture handling,
request-origin protection and error behavior. Check the actual built runtime and
browser download at 1440x900 and 1280x720. Run applicable lint/type/unit/browser/build
and provisioning/recovery checks; retain new evidence separately from historical runs.

No schema migration is expected; read grants are established by the existing
provisioning path and must be tested before live application. No existing data or
backup is removed. Download started is not proof the user saved a file or stored it
on an independent device. All-project access remains local/unverified; this feature
does not add authentication, public exposure, final release approval or pilot launch.

## Recorded implementation evidence

Fresh verification
records the eight-command PASS, 146 unit/integration and 32 browser tests, five
recovery tests, actual built/live downloads at both target widths, and separate-instance
restores of downloaded synthetic and live archive pairs. The active application
remains at `http://127.0.0.1:3000/`. Live provisioning preserves the existing role,
adds the required read grants, and runs no schema migration or project mutation.
The source is `a9d663c` with `sourceDirty=true`; earlier manifests remain historical.
Independent storage remains deferred under ADR-032. No pilot or final release
approval follows from these results.

## Amendment D-169 (2026-11-13, #118)

The generated download archive is deleted after its response stream ends; the verified dump and
metadata are still retained without pruning. Downloads have a 60 s cooldown and refuse to run when
they would leave less than twice the real-backup reserve. See [D-169](../02_DECISION_REGISTER.md).
