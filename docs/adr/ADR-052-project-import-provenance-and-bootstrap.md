# ADR-052 — Project import: provenance, bootstrap relation and limits

Status: Accepted 2026-10-31 for D-106, under owner-approved D-104 /
[ADR-050](ADR-050-project-export-and-import.md). M7 maintenance. Designed by the import
task orchestrator (claude-opus-5-5). Two independent design reviews ran in parallel,
claude-opus-5-5 at xhigh and gpt-6-astra at high (Fast); both returned PROCEED WITH CHANGES
and every change is applied below. Evidence and comparison:
`reports/delivery/2026-10-31/project-import-review.md`.

## Context

ADR-050 decisions 4 and 6 leave three questions to the import task: how an import change set
records its provenance, how an import relates to the existing project bootstrap, and the
size limit (rule E13). Today `ProjectService.createProject` writes, at sequence 1, the
project row, a `BOOTSTRAP` change set (`source_type = SYSTEM`, reason `OTHER`), a
`PROJECT_CREATED` audit event and a `CREATE_PROJECT` receipt. Change sets, audit events and
receipts have a first-row exception in the sequence triggers (`drizzle/0001_m2a_core.sql`);
revisions and their owned rows do not: they must carry `projects.change_sequence + 1`
(`0001`, `0002`, `0011`). The legacy workbook import (ADR-029/036) runs as a later mutation
on an existing project with source type `LEGACY_IMPORT`, a `legacy_imports` table and batched
inserts in one transaction.

## Decision

1. **Provenance without a migration.** The import change set uses the existing source type
   `MANUAL`, code `IMPORT` and `source_reference = project-transfer:sha256:<64 lowercase hex>`.
   `MANUAL` is accurate: a named user chose the file, reviewed the preview, acknowledged every
   warning and supplied the reason. `SYSTEM` stays reserved for application-generated change
   sets and `LEGACY_IMPORT` for the workbook adapter and its `legacy_imports` evidence. No code
   branches on `source_type`; screens only display it. The reference prefix, the
   `PROJECT_IMPORTED` audit event and the receipt identify an import completely.
   **No migration**: no schema change, so image rollback to the previous release stays
   possible and no migration step is needed (the routine pre-deploy backup still runs).
   Rejected: a new `PROJECT_TRANSFER` enum value. It adds a one-way schema step that blocks
   image rollback, for a label the reference already carries.
   Reason code, internal reason and customer explanation come from the file's `changeSet`
   when present and the user may edit them; an export has none, so the user enters them.
   `LEGACY_IMPORT` is not a transfer reason code.
2. **An import is its own bootstrap.** The import commit replaces `createProject` for the new
   project. It writes no `BOOTSTRAP` change set and no `PROJECT_CREATED` event, so nothing
   labels the project as an empty manual creation. Its content is the project's first
   sequence (1): the import change set, every vocabulary row, phase, scope item, estimate,
   allocation and resource assignment, one `PROJECT_IMPORTED` audit event and one
   `IMPORT_PROJECT` receipt. The import change set stays open, as the bootstrap does (amended by D-120 / [ADR-062](ADR-062-import-and-refresh-change-sets-closed-at-insert.md): inserted closed and never eligible for manual edits). After
   commit the UI opens the project with the notice "Project imported", not the bootstrap hint.
   Only `loadCreatedProjectResult` (the `CREATE_PROJECT` replay) and that hint assume a
   `BOOTSTRAP` change set; neither sees an imported project, and new code must not assume one.
3. **Write protocol for a project that does not exist yet.** The pure analysis runs first,
   outside any transaction. Then, in one `READ COMMITTED` transaction:
   1. set the transaction-local `lock_timeout` (the service's bounded value);
   2. take `pg_advisory_xact_lock(hashtext('scopedelta/project-code:' ||
      <normalizeControlledName(code)>))`, so only codes that normalise alike wait for each
      other (a hash collision only adds waiting);
   3. re-check the receipt for `requestId` (see 4);
   4. compare the chosen code with every existing code by `normalizeControlledName` (E2);
      a match is 409 `PROJECT_CODE_EXISTS`;
   5. resolve the current model and lookup versions (decision 6);
   6. insert the project row with `change_sequence = 0`;
   7. insert the change set, then all rows stamped with sequence 1 (UUIDv7 ids, ≤ 250 rows per
      statement, as in the legacy import), then the audit event and the receipt;
   8. update `projects.change_sequence` from 0 to 1 conditionally, and commit.

   `createProject` takes the same per-code advisory lock, sets the same lock timeout and
   repeats the normalised-code check inside its transaction. On both paths 55P03 is a specific
   retryable 503 (`PROJECT_CREATE_BUSY`), and 23505 is mapped by constraint:
   `projects_code_unique` → `PROJECT_CODE_EXISTS`; the global request-id index → re-read the
   receipt after rollback and replay or return `IDEMPOTENCY_KEY_REUSED`. Any other error rolls
   back everything; no partial project can exist.
4. **Replay before analysis.** Commit looks up the receipt for `requestId` before the
   analysis and again after the lock. A receipt with command `IMPORT_PROJECT` and an equal
   payload returns the stored project (`replayed: true`) without re-analysing, so a retry
   after a lost response never meets E2 or a changed calculator. Any other receipt is 409
   `IDEMPOTENCY_KEY_REUSED`. The payload holds the actor, the file SHA-256, the preview
   fingerprint, the acknowledged ids (sorted and de-duplicated, because `canonicalJson` does
   not sort arrays), the chosen code and name and the change-set fields; never the file.
5. **Preview binding.** Preview and commit run the same pure analysis on the same content.
   Preview returns the file SHA-256 and a **preview fingerprint**: the SHA-256 of the canonical
   JSON of the calculator and lookup version identities, every recalculated total, every
   resolved allocation row, every issue id and the chosen code and name. Commit requires both;
   a different SHA-256 or fingerprint is 409 `IMPORT_PREVIEW_STALE` (re-preview). The
   acknowledged ids must equal exactly the warning ids raised; otherwise 409
   `IMPORT_WARNINGS_CHANGED`. Any error blocks commit.
6. **Calculation.** Every estimate is calculated with `CURRENT_CALCULATOR_VERSION` through the
   registry; stored inputs are the calculator's normalised inputs, and components, trace,
   warnings and override summary are stored as calculated. The model and lookup version rows
   are those of `managedModels` / `managedLookups` (lookups remain `260722-v1`), ensured by the
   idempotent `createApprovedLegacyDefinitions` before the import transaction and verified with
   `requireManagedModel` / `requireManagedLookup`. Each model's required allocation target is
   used (`legacy_psp/selected_expected_effort`, `direct_hours/direct_effort`); allocation rows
   are `HOURS` with `basis_value = resolved_hours`. Every estimate passes
   `validateEstimateValues` before insertion, so a complete file passes baseline preflight.
   - **W3** is raised when `calculatorVersion` is present and differs from the current version
     (any other string), or when `calculated` is present and any of its four totals differs
     numerically from the recalculation at 6 decimal places.
   - **E8, consistency first:** when `calculated` is present, `HOURS` rows must add up to
     `calculated.expectedEffortHours`; without `calculated` and without W3 they must add up to
     the recalculated expected effort. Redistribution never repairs an inconsistent file.
   - **Redistribution** (W3 accepted, recalculated effort differs from the rows' total): rows
     are rescaled with the largest-remainder rule using the old rows as weights; the preview
     shows old and new hours per phase. Old rows totalling 0 with a new effort above 0 is E8.
     A new effort of 0 keeps the rows with 0 hours. `PERCENT` rows always convert with the
     same rule (spec 7.3). Neither conversion produces a negative row; both add up exactly.
7. **Reconstruction.** Sort orders follow file order, 0..n-1 within each sibling list of
   phases and scope items, and for resource types, tags, dimensions, dimension values and
   resource assignments. Parents come from tree placement. Outline codes are stored verbatim
   (duplicates only raise W4). Vocabulary is inserted with the single-definition write rules
   (trimmed, non-blank, database uniqueness), not the setup screen's character rules, so
   legacy multi-line values round-trip. E5 checks the database unique keys exactly as stored
   (tags by category and the definition service's normalised name). E6 treats an omitted and a
   null resource phase as the same value, matching the `NULLS NOT DISTINCT` key. The candidate
   tree passes `validate-hierarchy` and `validate-phase-hierarchy`. The code and name entered
   at import follow the project creation rules (`projectCreateSchema`).
8. **Issue ids.** Each error and warning has a stable id `<rule>:<subject>`. The subject is
   `phase:<ref>` or `scope:<ref>` for phases and scope items, and the JSON Pointer of the entry
   otherwise (for example `W3:scope:s-cell-plc`, `E3:phase:design`, `W1:/tags/3`, `E13:/`), so
   ids cannot collide between the two ref lists or through separators in names. One issue per
   id keeps every distinct message (capped, with a count of the rest) and every JSON path; E4
   names the unresolved key. The returned list is capped; a truncated warning list is itself an
   error, so every warning that commit requires is always visible. E2 also covers the effective
   code and name (from the file or entered by the user): they must follow the project creation
   rules (`projectCreateSchema`).
9. **Limits (E13) and transport.** `PROJECT_TRANSFER_LIMITS` in the contract: 10 MiB of UTF-8
   file bytes, 5,000 scope items including the root, 1,000 phases, plus a nesting depth of at
   most 64 for scope and for phases. Depth and counts are checked by a non-recursive pass over
   the parsed JSON before the recursive schema runs. The request is JSON with the file content
   as a string; the browser encodes it with `JSON.stringify`, which at most doubles a valid
   JSON file. The routes therefore accept at most 2 × 10 MiB + 64 KiB of request body. They
   require `Content-Length` (411 otherwise, because the proxy would truncate a longer chunked
   body before the route sees it), return 413 when it exceeds the cap, and stop reading beyond
   it. Because `src/proxy.ts`
   matches every path and Next.js buffers proxied bodies only up to `proxyClientMaxBodySize`
   (default 10 MiB, truncating silently), `next.config.ts` raises that limit to the same cap.
   Other routes keep their own validation; the larger buffer is accepted for the trusted LAN
   deployment. The SHA-256 is of the UTF-8 encoding of the submitted string; a leading BOM is
   stripped by the client before sending and lone surrogates are rejected (E1). Tests cover the
   real server just under and over the cap, 5,000 items, maximum depth and association-heavy
   files.
   **Amended 2026-11-02 by D-124 (security review N2):** before the Unicode walk and the schema,
   one iterative admission pass also limits the parsed JSON to 1,000,000 values, 50,000 entries
   in any array (including every `tags` array) and general JSON depth 160 (E13; a preview is refused before
   any database read, a commit after its receipt lookup). A populated document at the four limits above measures 409,206 values,
   widest array 4,937 and depth 133. Schema diagnostics stop at the 500-issue presentation cap;
   an unknown remainder is shown as "More issues were omitted." Export warns on the same limits.
10. **Routes and access.** `POST /api/projects/import/preview` and
    `POST /api/projects/import/commit`. Both apply the existing write-request checks
    (same-origin, JSON content type) and require a valid D-097 actor header. Preview only
    validates the header (`requestBrowserActor`) and writes nothing, not even the local user
    row; commit persists the actor as project creation does. The `PROJECT_IMPORTED` summary
    carries the file's `source` (kind, project code, change sequence, application revision),
    the source format version, counts, the W3 count and the acknowledged ids. The UI action
    "Import project" sits next to project creation and needs Edit mode and a named profile.

## Consequences

- No schema change and no migration; image rollback to the previous release stays possible.
  The previous image reads imported projects normally, because no code path requires a
  `BOOTSTRAP` change set except the `CREATE_PROJECT` replay.
- Imported projects are identified by change-set code `IMPORT`, the
  `project-transfer:sha256:` reference and the `PROJECT_IMPORTED` event.
- `createProject` gains the per-code advisory lock, a lock timeout and an in-transaction
  normalised-code check; its behaviour is otherwise unchanged.
- The contract mirrors stored data, so an import can create scope titles over 500 characters
  and long tag or dimension texts, as the legacy workbook import already can. The single-item
  editors keep their limits (title 500), so editing such an item requires shortening it first.
- A value too long for a database index (PostgreSQL 54000) fails the commit with 422 and
  nothing is written.
- `reviewNotes` and rationales are shown in the preview only and are not stored (ADR-050).
- The application-wide proxy body buffer grows to about 20 MiB; a 10 MiB file is held in memory
  several times during analysis, and the limits bound both.
