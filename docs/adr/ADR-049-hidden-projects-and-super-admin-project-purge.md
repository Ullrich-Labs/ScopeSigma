# ADR-049 — Hidden projects and super-admin project purge

Status: Accepted 2026-10-31 for owner-approved D-102 and D-103. Decision B1 (token gate) and the token check in B3 are amended by D-107 / [ADR-053](ADR-053-install-time-admin-password-and-purge-login.md). M7 maintenance. Two
parallel independent design reviews checked the design: claude-opus-5-5 at xhigh
(PROCEED WITH CHANGES) and gpt-6-astra at high (REDESIGN). Their findings were applied
or resolved as recorded in `reports/delivery/2026-10-31/project-purge-design.md`. Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

## Context

Every guided-tour run creates a permanent practice project (ADR-038), and live already
holds 16 projects. V0 has no archive or hide, so pilot users see practice and demo
projects next to the real one (full review F-9). The owner approved two features on
2026-10-31:

1. **Hide projects (D-102):** practice/demo projects can be hidden from the project list
   without deleting anything, and can be unhidden.
2. **Super-admin purge (D-103):** "I want a Super admin possibility to clean up projects
   and remove them."

D-103 departs from AGENTS.md invariant 11 and D-011 ("no application hard deletion"),
from the delete-rejecting immutability triggers, and from the restricted application
role, which has no DELETE or TRUNCATE. This ADR records the bounded exception.

Facts this design relies on, checked against the code:

- **Credentials.** The served container holds only the restricted application role
  (`DATABASE_URL`). The `migrate` and `operations` containers use `POSTGRES_USER`. The
  official PostgreSQL image creates that user as a **superuser**. On the Dell host, both
  passwords come from the same private `.env` file.
- **Backups.** Browser backups run `pg_dump` as the application role, which therefore
  needs SELECT on every table. Any LAN client can download a full dump (F-20).
- **Restores.** Restores run `pg_restore --no-owner --no-acl` and then
  `provisionApplicationRole`. Restored functions therefore get default privileges
  (EXECUTE for PUBLIC), and a freshly created database grants TEMP to PUBLIC.
  `verifyCurrentSchema` checks an exact table list.
- **Project-scoped tables.** Every project-scoped table carries `project_id` and
  composite foreign keys `(project_id, …)`. `scope_item_revisions → scope_items` is
  `RESTRICT`, and `scope_items_current_revision_fk` is `ON DELETE RESTRICT DEFERRABLE`;
  PostgreSQL never defers RESTRICT. The estimate and phase current-revision keys are
  `NO ACTION DEFERRABLE INITIALLY DEFERRED`. The pair `scope_items` /
  `scope_item_revisions` therefore cannot be deleted one table at a time.
- **Only-growing state.** The application role can INSERT, and can UPDATE only current
  pointers, lifecycle mirrors, publication columns and `projects.change_sequence` /
  `updated_at`. It cannot close Change Sets. The `projects_protect` trigger forces
  `change_sequence + 1` on every `projects` UPDATE. The 0010 latest-pointer triggers pin
  current pointers to the latest revision, so a pointer can change only with a new
  revision row. Baselines, their memberships and seals do not increment the sequence.
  Tags, dimensions, dimension values and resource types have no sequence trigger.
- **Workspace selection.** The workspace falls back to the first listed project when
  the chosen id is not in `/api/projects` (`workspace-screen.tsx`). The guided tour
  selects its project by id. There are no deep links to a project.
- **Shared names.** All tour projects share the name "Guided tour practice · synthetic".
  Only `code` is unique.
- **Persistent Edit mode.** Under D-100/D-101 / ADR-048, Edit mode stays on after a save
  until the user switches to View.
- **Network.** V0 has no authentication (D-015, D-097). LAN access goes through Caddy
  over HTTPS with an exact Host allowlist (ADR-035, ADR-039).

## Decision A — hidden projects (D-102)

1. **Storage.** Additive column `projects.hidden boolean NOT NULL DEFAULT false`, which
   rewrites no row. Hiding changes list visibility only. It is not project content:
   baselines, calculations, deltas and history are unaffected. It is therefore a mutable
   mirror recorded through the write protocol, not a revisioned field (invariants 5 and
   7 are unchanged).
2. **Write path.** A single-item project mutation `project.setHidden { requestId,
   hidden, expectedHidden }` is available in Edit mode with a named profile and an
   explicit D-097 actor. It follows the full write protocol:
   - project row lock first, then the receipt check;
   - `hidden` is set **in the same UPDATE** as `change_sequence + 1`;
   - one audit event `PROJECT_VISIBILITY_CHANGED` with `{ from, to }`, and a receipt.

   It creates **its own Change Set**, not the user's selected one, so customer-facing
   Change Set trails stay clean. That Change Set has source `SYSTEM`, reason `OTHER` and
   internal reason "Project hidden from the project list" or "Project shown in the project
   list". A stale `expectedHidden`, or a request that would change nothing, returns 409 and
   writes nothing. The application role gets column UPDATE on `projects.hidden` only.
   A hide counts as a project change, so a baseline with identical content can follow it.
   This is accepted.
3. **List and selection.** `/api/projects` returns **every** project with its `hidden`
   flag. Filtering happens in the client and is kept separate from selection:
   - the selector omits hidden projects unless **Show hidden projects** is on (stored
     per browser);
   - the selected project stays selected and shown even when it is hidden;
   - hidden projects are labelled with the text "Hidden" (invariant 20);
   - with no valid selection, the workspace opens the first **visible** project;
   - if every project is hidden, the empty state says so and offers the toggle.

   A hidden project works normally for reading and editing. Its heading shows a "Hidden
   from project list" notice and, in Edit mode, **Unhide**. **Hide from project list**
   asks for confirmation, because Edit mode now stays on after saves (ADR-048). After a
   hide or unhide, Edit mode stays on and the project stays open.
4. **Guided tour.** New tour practice projects are **created hidden**. The bootstrap
   inserts `hidden = true`, and its creation audit summary records it. Because selection
   no longer depends on list membership, start, resume, reload and **Return to practice
   project** keep working while hidden projects are not shown; tests cover this. Existing
   projects are not changed. The owner hides old practice projects manually.
5. **Retention.** Hidden projects remain in every backup, manifest and restore. Their
   history keeps the hide/unhide events.

## Decision B — super-admin project purge (D-103)

### B1. Capability gate (not authentication)

1. **Token.** The token is generated only: `docker compose --profile tools run --rm
   operations pnpm admin:token generate`, run with the owner database connection. It
   creates 32 random bytes encoded as base64url. The command prints the token once to
   the operator's terminal; `--rm` keeps Docker from retaining the container's output.
   The database stores only `sha256(token)`, in the singleton table `admin_settings`.
   - There is no owner-chosen token. The hash is in every backup, and a fast unsalted
     hash of a memorable passphrase could be cracked offline; a 256-bit random value
     cannot.
   - `admin:token status` reports whether a token is configured and when;
     `admin:token clear` disables the capability. Running `generate` again rotates the
     token.
   - The token never enters Git, Compose or `.env` files, application logs or HTTP
     responses.
2. **Privileges.** The application role may SELECT `admin_settings` (backups need it)
   but may not write it. Only the owner role writes it.
3. **Disabled state.** Without a configured token, the Admin page states "Super admin is
   not configured on this server", explains how the owner enables it, and shows no
   controls. Every admin API except `GET /api/admin/status` returns 403
   `ADMIN_DISABLED`.
4. **Admin page.** The page is a separate route, `/admin`, linked from the About dialog
   only when the capability is configured.
   - The administrator enters the token on the page. It is held in page memory only,
     never in localStorage, sessionStorage or cookies, and is lost on reload.
   - It is sent as `Authorization: Bearer <token>` on each admin request. Caddy's access
     log redacts `Authorization` by default; a custom header would not be redacted.
   - While a token is held, a persistent "Super admin" banner (text, not colour only)
     offers **Leave super admin**, which discards it.
   - The page states that the token is a shared secret, not authentication or an account.
5. **Server check.**
   - The server compares `sha256(token)` with the stored hash using
     `crypto.timingSafeEqual`.
   - Failed attempts are limited per server process: 5 failures in a rolling 15 minutes
     return 429 with `Retry-After` until the window clears. The limit is global because
     all clients arrive through Caddy, so a LAN client can lock the owner out
     temporarily; this is accepted.
   - Neither the token nor any error object that might contain it is ever logged or
     returned. Tests capture stdout and stderr and assert that a disposable token never
     appears, on both the success and the failure paths.
   - Admin routes keep the Host allowlist and the same-origin JSON checks for writes.
6. **Not authentication.** Anyone who knows the token can purge. F-20 is unchanged.
   Real authorization remains future work (F-008 roles).

### B2. Purge flow

`POST /api/admin/projects/{projectId}/purge` requires the bearer token, an explicit
D-097 actor (the log records who), and the body `{ confirmCode, expected: {
changeSequence, rowCounts } }`.

- **Summary first.** The Admin page lists every project and shows, for each: code,
  name, created date, sequence, hidden flag, row counts for every project-scoped table,
  and the baselines with their names and sequences.
- **Confirmation by code.** The administrator types the project's **code** exactly; the
  name is shown next to it. The code is used because it is unique and names are not:
  every tour project shares one name.
- **Expected state.** `expected.rowCounts` must contain exactly the keys of the static
  project-table list.

Server steps:

1. Verify the token (rate-limited).
2. **Pre-check** in one read-only snapshot: the project exists and is hidden, the code
   matches, and `change_sequence` and all row counts equal `expected`. If not, return 409
   `PURGE_STATE_CHANGED` or 422 `PURGE_PRECONDITION`, with no backup taken and nothing
   written.
3. **Full backup.** Run the existing `createBackup` with `serializeCapture`; a
   concurrent backup returns 409 `BACKUP_BUSY`. Then run `readVerifiedBackup` (checksum,
   size and manifest) and record the dump filename, byte size and SHA-256. If this step
   fails, nothing is deleted. No code path reaches step 4 without a verified backup; a
   test proves it.
4. **Database purge.** Call `admin_purge_project(…)` (B3) in one `READ COMMITTED`
   transaction with a bounded `lock_timeout`. The call goes through node-postgres with
   bind parameters. The token is never placed in SQL text.
5. Return the purge-log id, the deleted counts and the backup reference. If step 4
   fails, the backup is retained, nothing is deleted, and the error says so.

**Why the backup contains exactly what is purged.** The backup snapshot is taken after
the pre-check and before the purge lock. Under the facts above, a change to a project's
data through the application role either adds a row or increments `change_sequence`. A
pointer change adds a revision row; a baseline adds baseline rows; a vocabulary entry
adds a row. Sequence and counts can therefore only grow. If they are equal at the
pre-check and again under the purge lock, they were equal in the snapshot.

This rests on the stated premises: no owner-role maintenance on the project during a
purge, no reuse of project UUIDs (they are server-generated UUIDv7 values), and no new
application UPDATE grant that changes data without a sequence increment. A grant change
must revisit this argument.

**Hidden first.** A purge requires the project to be hidden. This adds a reversible,
recorded step before the irreversible one for existing projects, and confines purge to
projects already out of everyday view. Tour practice projects start hidden, so for them
the code confirmation is the deliberate step.

**Lost responses.** A purge has no request id. If the response is lost, the purge log on
the Admin page shows whether the purge completed; a retry finds no project (404).

### B3. Database function and trigger exemption

`admin_purge_project(p_purge_id uuid, p_project_id uuid, p_confirm_code text,
p_admin_token text, p_expected_sequence bigint, p_expected_counts jsonb,
p_backup_filename text, p_backup_bytes bigint, p_backup_sha256 text,
p_actor_user_id uuid, p_source_revision text) RETURNS jsonb` (`p_purge_id` is a
server-generated UUIDv7).

- **Definition.**
  - `STRICT` (any NULL argument returns NULL and does nothing; the server treats NULL as
    failure). All checks also use `IS DISTINCT FROM`.
  - `SECURITY DEFINER`, **running as the superuser** that owns migrations (after a
    `--no-owner` restore: the restoring superuser).
  - `SET search_path = pg_catalog, pg_temp`, with every object schema-qualified
    (`public.…`).
  - Dynamic SQL is built only with `format('%I.%I', …)` over names read from
    `pg_catalog`. Caller-supplied JSON keys are compared with the static list, never
    used as identifiers.
- **Privileges.** Migration 0013 itself runs `REVOKE ALL … FROM PUBLIC`.
  `provisionApplicationRole` grants EXECUTE to the application role (its name is not
  known in the migration SQL) and re-asserts the revocation.
  `restoreBackup` also revokes PUBLIC EXECUTE on the purge and helper functions
  **immediately after `pg_restore`**, before any verification that could fail and leave
  the database retained. A test asserts the definer setting, the search_path setting and
  the ACL.
- **Order of checks.** The function:
  1. requires a configured token hash and `sha256(convert_to(p_admin_token, 'UTF8'))`
     to equal it; otherwise it raises `ADMIN_NOT_AUTHORIZED`. The comparison is on
     digests of a 256-bit random secret, so timing reveals nothing useful;
  2. takes the project row lock first (`SELECT … FOR UPDATE`);
  3. requires `hidden`, `code = p_confirm_code`, `change_sequence =
     p_expected_sequence`, an exact match between the keys of `p_expected_counts` and the
     static table list, and equal counts under the lock;
  4. validates the backup reference format: the `createBackup` filename pattern, a byte
     size greater than 0, and 64 lowercase hex characters for the SHA-256.
- **Log row.** The function inserts the purge-log row (B4) with `transaction_id =
  pg_current_xact_id()` and `purged_at = transaction_timestamp()`.
- **Deletion.** The function deletes in foreign-key-safe order from a static list using
  `DELETE … WHERE project_id = p_project_id`. The `scope_items` / `scope_item_revisions`
  cycle (and, for uniformity, the estimate and phase pointer pairs) is deleted in **one
  statement** with a data-modifying CTE, because foreign-key checks run at the end of the
  statement. Every deleted count comes from `RETURNING` and must equal the expected count.
  The `projects` row is deleted last. Foreign-key enforcement stays on throughout; the
  design never uses `session_replication_role` or `DISABLE TRIGGER`.
- **Final check.** A catalog scan of every `public` table with a `project_id` column,
  except the purge log, must find no row for the project. A test fails if any
  project-scoped table is missing from the static list.
- **Trigger exemption.** The protection trigger functions on project-scoped tables are
  `protect_project_row`, `protect_scope_item_row`, `protect_change_set_row`,
  `protect_estimate_row` and `protect_phase_row`, plus `reject_immutable_row_change` for
  rows that have a `project_id`. Each returns `OLD` for `DELETE` only when
  `project_purge_authorized(project_id)` is true. That function is true only if a
  purge-log row exists for that project with the **current** `pg_current_xact_id()` and
  `purged_at = transaction_timestamp()`.
  - The check sits in a nested `IF` after `TG_OP = 'DELETE'`, so UPDATE paths never call
    it and UPDATE is never exempted.
  - Tables without `project_id` (users, calculation models, lookup sets and entries,
    which keep their existing rules) and the purge log itself are never exempted. The
    purge log uses its own unconditional trigger function.
- **Application role afterwards.** It still has **no DELETE or TRUNCATE** on any table,
  and no write grant on `admin_settings` or the purge log, so it can neither forge a purge
  authorisation nor delete outside the function. `verifyApplicationRecoveryRole` checks
  this, and also checks that PUBLIC has no EXECUTE on the purge function.

**Accepted limit (review disagreement, resolved).** The database cannot read backup
files, so it validates only the format of the backup reference. A party holding **both**
the token and the application database password could call the function directly with a
made-up reference and skip the backup. That password is a host secret kept in the same
private `.env` as the superuser password, so its holder can already change or delete any
data and backup file. No database-side attestation would stop them. The backup guarantee
is enforced on the only exposed path (HTTP), and tests prove it.

### B4. Project-independent purge log

Table `admin_project_purges`: `id`, `project_id` (no foreign key to `projects`),
`project_code`, `project_name`, `project_created_at`, `final_change_sequence`,
`row_counts` (jsonb), `backup_filename`, `backup_bytes`, `backup_sha256`,
`actor_user_id` (foreign key to the global `users` table), `actor_name`,
`actor_assurance`, `source_revision`, `transaction_id` (xid8), `purged_at`. The table is
insert-only and always immutable; only the purge function inserts into it. The
application role may SELECT it, and the Admin page lists it. It is included in every
backup.

Transaction ids restart in a new cluster after a restore. A stale log row can only match
a project that no longer exists in that database, and the timestamp check (B3) narrows it
further.

### B5. Isolation

Deletes are filtered by the target `project_id`. Composite foreign keys make
cross-project references impossible, and RESTRICT / NO ACTION keys make any unexpected
reference abort the whole transaction instead of cascading. Global rows are never
purged. Tests prove that the per-table row fingerprints of every other project, global
rows included, are identical before and after a purge. The fixture includes baselines,
seals, legacy-import rows and resource assignments.

### B6. Recovery and compatibility

- **Pre-0013 backups.** Restoring a backup taken before 0013, then migrating forward,
  must keep working. Schema verification is migration-aware: before the forward
  migration, a backup is checked against the table set of its own migration level; after
  it, against the current set. Provisioning skips grants and revokes for objects that do
  not exist yet. A pre-0013 restore and forward-migration test covers this.
- **Recovering a purged project.** It can be recovered only from its pre-purge backup.
  The backup is restored into a separate database with the existing restore command and
  inspected there. V0 has no single-project merge into a live database. Returning live to
  the pre-purge backup is a whole-database recovery that discards later changes to other
  projects; it needs the owner's approval (RECOVERY_RUNBOOK).
- **Old tokens.** A restore brings back the token hash stored in the backup, which may be
  an older or cleared one. After any recovery, the runbook requires `admin:token clear`
  or `generate` before the recovered runtime is exposed.
- **Disk use.** Pre-purge backups follow the existing "retain all" policy and count
  toward disk use (F-14).

## Invariant amendments

- **AGENTS.md invariant 11 / D-011:** no application hard deletion exists in V0 except
  this token-gated, backup-first purge of a whole hidden project through one database
  function (D-103). Removal inside a project remains terminal retirement.
- **Invariants 6 and 8 (immutability):** unchanged for every operation. A purge never
  modifies a revision or baseline; it removes the whole project, including all its
  revisions and baselines.
- **Invariant 9 (Change Sets):** a purge is not a project mutation; the
  project-independent purge log records it. Hide and unhide are project mutations with
  their own system Change Set.
- **D-077 / ADR-038:** amended. Practice projects are created hidden, and a super-admin
  can remove them.

## Consequences

- **Migration `0013` is additive.** It adds the column with a constant default, two
  admin tables, the purge and helper functions, `CREATE OR REPLACE` of the protection
  trigger functions, and the function ACLs. No constraint changes, and no data rewritten.
  Rolling the image back past 0013 is not possible; recovery needs a backup restore.
- **Data loss is possible by design.** It is bounded by the token, the hidden-first rule,
  the exact code confirmation, the state guard and a verified full backup taken
  immediately before.
- **Owner action.** The capability stays disabled on live until the owner runs
  `admin:token generate` privately. The orchestrator does not configure it.
- **Accepted limits.** The token is a shared secret (not authentication). The global rate
  limit can lock the owner out temporarily. The function runs as superuser, so it is kept
  narrow and hardened. The backup reference is checked for format only (B3). A purged
  project cannot be merged back into a live database that has moved on.

## Amendment 2026-11-05 — D-137 / ADR-075

Placement only: **Show hidden projects**, **Visibility history** (available in View and Edit) and, in Edit, **Hide/Unhide** move into the project switcher. The "Hidden" text label is shown as a switcher tag and in the status bar, replacing the heading notice (the project title row is removed). The hide confirmation stays a modal; list/selection rules, purge and its gate are unchanged. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
