# ADR-071 — Refresh re-application warning for every file after a later refresh

Status: **Accepted 2026-11-05 (owner), implemented** (D-131). Proposed by night-run reserve task R1;
the owner replied "2. Approved." to night-report owner item 2. This is a per-feature amendment of the
D-096 freeze, like D-112 and D-130. It amends
[ADR-056](ADR-056-refresh-import-into-existing-project.md) decision 1.4. Implementation record:
refresh re-application warning.
Recorded base: `3e2825a`. Investigation:
[refresh "already applied" note](../archive/planning/REFRESH_ALREADY_APPLIED_NOTE.md).

## Context

E27 blocks a file whose exact text (SHA-256) was already applied to the project. A copy with the
same content but different bytes passes E27. Examples are a re-saved, reformatted or AI-regenerated
copy, or a second file from the same base.

The refresh merge is value-based. A local value equal to the base value counts as "unchanged" and is
replaced by the file value without a conflict. That leaves a gap:

1. The export has title `A`.
2. A refresh sets the title to `B`.
3. A user deliberately sets the title back to `A`.
4. A stale copy of the refreshed file now applies `B` again, with no conflict.

When the copy adds no items, W12 does not fire. The user then sees only the change line and the
generic W13. ADR-056 decision 2 names this weakness only for a wrong base sequence. Here the base is
truthful but the file is stale. No data is lost: revisions are immutable and the undo stays in
history. But a deliberate undo can be reversed without a specific warning.

## Decision

1. **W12 is raised whenever a refresh committed after S**, that is, when any `PROJECT_REFRESHED`
   audit sequence is greater than the file's base sequence. The rule no longer depends on whether the
   file adds entities.
2. **New message:** "A refresh committed after this base. This file may repeat changes from that
   refresh, undo later edits back to it, or add items that duplicate items it added. Export again and
   start from the current state."
3. **Unchanged:**
   - W12 stays a warning with the same id (`W12:/source`), so a legitimate second file from the same
     base remains possible.
   - *Select all other warnings* still leaves W12 out, so it needs its own tick.
   - E27, the merge rules, conflicts, the write protocol, the fingerprint inputs and the API do not
     change.
   - No migration.

## Alternatives

- **Keep W12 limited to added entities.** This leaves the gap above unnamed.
- **Make a refresh after S a blocking error.** This is the safest option, but it forbids
  disjoint-edit files prepared from the same export. That use is legitimate, though discouraged.
- **Revision-aware merge** (treat local as changed when its revision is newer than the base
  revision, even if its value equals the base). This changes conflict behaviour for every refresh
  and is too large for the freeze.
- **Content-hash E27.** This misses copies with even a small edit.

## Consequences

- Every stale file after a refresh shows one explicit, individually acknowledged warning. W12 is
  extended only in its trigger condition and wording. Files from a base after the last refresh are
  unaffected.
- **Tests (size S):**
  - Domain `plan.test.ts`: W12 is raised when a refresh is after S and the file adds no items; it is
    not raised when every refresh is at or before S.
  - Integration: export, refresh F (`A` → `B`), manual revert to `A`, then a re-saved copy of F.
    The preview has W12, has no E27, and lists the title change. A commit without the W12
    acknowledgement fails with `REFRESH_WARNINGS_CHANGED`.
  - The existing W12 tests are kept: a manual change set coded `REFRESH` gives no W12, and the
    select-all exclusion still applies.
  - Update ADR-056's W12 table row and the refresh field help.
