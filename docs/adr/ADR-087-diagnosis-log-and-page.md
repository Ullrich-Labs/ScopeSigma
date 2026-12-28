# ADR-087 — Diagnosis log and diagnosis page

**Status:** Accepted by the owner on 2026-11-13 (D-165). The owner answered the seven design questions of
#108 on 2026-11-13: open access without login or admin
password (chosen deliberately); record server errors, warnings and request summaries, client errors and failed
requests, and user actions by action name only; never payloads or field values; bounded rotating storage inside the
app, not project history and not backed up; a time-limited verbose switch; export as a file, and the log must be
attachable to the bug report; "database restarted at …" on the page and in the status bar, with notifications a
separate later decision. Amends the D-096 pilot-first scope freeze for this feature only, amends invariant 11 for the
bounded retention of this log, and amends [ADR-084](ADR-084-header-bug-report-to-issue-tracker.md) decision 1 (what a
bug report may carry). Implementation tickets are linked from #108.

**Amended by D-170 / [ADR-091](ADR-091-bug-report-prefilled-github-link.md) (2026-11-15):** decision 9's **Attach diagnosis log**
checkbox and server-built extract are replaced by **Download diagnosis log (.txt)** in the bug-report dialog (the export below,
last 30 minutes); the client action `bug.report_submitted` becomes `bug.report_link_opened` and the server action
`bug.report_sent` is removed.

## Context

The owner asked for "a diagnosis page, showing verbose logging, error, warnings, etc, for debugging the application
directly from the UI. This should show user interactions and internal actions." Today the server has no structured
log: about six `console.error`/`console.warn` lines (for example `src/db/client.ts`, `src/application/about-service.ts`,
`src/config/bug-report.ts`) go to the container's stdout, and the browser reports nothing. The live PostgreSQL restart
alert (L-13a) was skipped on 2026-11-13 because this page is the intended place to see such events.

V0 has no authentication (invariant 22, D-097 / ADR-044); the only gated surface is the super-admin purge
(D-107 / [ADR-053](ADR-053-install-time-admin-password-and-purge-login.md)). The application database role has no
DELETE, TRUNCATE or DDL (`scripts/ops/application-role.ts`), and backups are a whole-database `pg_dump`
(`scripts/ops/database-recovery.ts`). AGENTS.md "Code boundaries" keeps calculators, rollups, allocation resolution and
delta arithmetic in pure domain modules without database, clock, network or filesystem access, and forbids queues,
Redis and new services in V0.

## Decision

### 1. One server logger, no new service

A small in-repository module, `src/application/diagnostics/` (logger, event types, store), is the only way the server
records diagnostic events. No logging library or external service is added; a library may replace the stdout writer
later only through a ticket.

- The API is level methods with a typed event: `diagnostics.error({ action, ... })`, `.warn`, `.info`, `.debug`. The
  event type (decision 2) has fixed fields only; there is no free-form object, so a payload cannot be passed by mistake.
- Every event goes to two sinks: one JSON line on stdout (warning and error always, info and debug only while verbose
  is on), so `docker logs` keeps working when the database is down; and the diagnosis store (decision 4).
- The store sink is write-behind: an in-process bounded buffer (at most 5,000 events) is flushed in batches (every
  second or 100 events) with one multi-row insert. When the buffer is full the oldest events are dropped and one
  `diagnostics.events_dropped` warning with the count is recorded when space returns. While the database is
  unreachable the buffer keeps events with their original time and flushes after reconnecting. A logging failure never
  fails or slows the request that caused it. This buffer is a plain array in the process, not a queue service.
- The existing `console.*` sites move to the logger with unchanged meaning.
- **Boundary.** `src/domain/**` and other pure modules never import the logger. Route handlers and application services
  log; a calculation that wants to report something returns it (as warnings and trace already do, invariant 15) and the
  caller logs. An import-boundary check (ESLint `no-restricted-imports` or the existing boundary tests) enforces this.

### 2. Event schema (privacy by construction)

Each event has exactly these fields; the table has a column per field and no JSON column.

| Field | Content |
|---|---|
| `id` | UUIDv7, server-generated (time-ordered) |
| `time` | server time the event happened (client events: server receive time) |
| `client_time` | client events only: the browser's own timestamp, for ordering within one tab |
| `level` | `error`, `warning`, `info`, `debug` |
| `source` | `server` or `client` |
| `action` | a developer-defined name from a fixed list, pattern `^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$`, for example `http.request`, `scope.item_saved`, `import.preview_failed`, `database.restarted` |
| `subject_project_id` | the project the event concerns, or empty; a plain UUID, no foreign key |
| `actor_key`, `actor_name` | the browser-local profile sent with the request (the existing actor headers), or empty; "typed in the browser, not verified" as everywhere in V0 |
| `outcome` | `ok`, `rejected` (4xx except 409), `conflict` (409), `failed` (5xx or exception), `dropped`, or empty |
| `http_method`, `http_route`, `http_status` | for request events: method, the **route template** (`/api/projects/[projectId]/items`), never the concrete URL or query string, and the status |
| `duration_ms` | integer duration where one exists |
| `request_id` | a UUID that `src/proxy.ts` assigns to every request and returns as `X-Request-Id`, so a failed request in the browser matches its server event |
| `error_name`, `error_code` | error class name from an allowlist (built-in and application error classes; anything else becomes `Error`) and a code matching one fixed form: a five-character SQLSTATE, an application client-safe error code from the shared enum, or a three-digit HTTP status; anything else is stored empty |
| `error_stack` | server and client: parsed frames only (see **Sanitizer** below), at most 2 KiB |
| `detail_time` | one timestamp fact where the action declares it, for example the PostgreSQL start time of `database.restarted` and `database.started_observed` |
| `detail_count` | one integer fact where the action declares it, for example the dropped-event count, the applied-migration count, query count, outage seconds |
| `detail_label` | one short label where the action declares it, from that action's allowlist or pattern: a tab name (`Scope`, `Estimates`, `Baselines`, `Plan`, `Calculators`), the release label (`RELEASE_LABEL` pattern) or a hex revision (7–40 characters) |
| `message` | a developer-written constant sentence, **derived on the server from the action catalogue**; clients never send it, and it is never built from request data, database values or error messages |
| `client_session` | a random id per browser tab, kept in session storage; not tied to a person |
| `browser` | client events: browser family and major version only (for example `Firefox 147`) |
| `server_instance` | a random id per server process start, so events from before and after an app restart can be told apart |

**Amendment (2026-11-14, #111).** The column is named `subject_project_id` because the purge leftover guard treats every `project_id` column as project data the purge must remove. The diagnosis log is deliberately retained until retention expires; the purge function is unchanged. The read API continues to use `projectId`.

Each catalogue entry names its level range, which of `detail_time`, `detail_count`, `detail_label` it uses (and the label's allowlist or pattern), and its constant message. A field an action does not declare is stored empty.

**Sanitizer.** One shared module (used by the server logger and by the client-events route, never trusting strings
from the browser as already clean) produces every `error_*` value. A stack frame is kept only when it parses into a
function name (identifier characters and dots, at most 80 characters, else `<anonymous>`), a location that is an
application source path (`src/…`) or an application asset path (`/_next/static/…`) with any scheme, host, query and
fragment removed, and line and column numbers. Every other frame (eval, `sourceURL`, extensions, foreign hosts,
unparseable lines) is dropped and counted as `<n frames omitted>`. The message line is never kept. Adversarial unit
tests feed values, query strings, custom `Error.name`/`code` values and crafted frames from both sources and prove none
reaches a row.

**Never recorded:** request or response bodies, field values, titles, descriptions, search or filter text, query
strings, file names or contents of imports, error message text from PostgreSQL or exceptions (these can quote values,
for example a duplicate key), headers other than the actor headers, cookies, IP addresses and full user-agent strings.
The logger API takes no message argument; a unit test over the action catalogue checks that every message is a constant
and every declared detail field has its type, allowlist or pattern.

### 3. What is recorded

- **Admission limits (total, per server process, per minute):** at most 2,500 server info and debug events and at
  most 500 server warning and error events are admitted to the store; client events have their own limit of 600
  (decision 5). Events beyond a limit are counted, not stored (stdout still gets warnings and errors), and one
  `diagnostics.events_dropped` summary per minute, outside the limits, records the counts. Limits apply when an event is admitted to the buffer, so at
  most about 3,600 events per minute are admitted; after a database outage the buffer (at most 5,000 events, decision 1)
  may flush its backlog at once, so a single minute can insert up to about 3,600 plus 5,000 rows. Implementation tests cover a warning and error burst and rejected client ingestion. Responses of the client-events route that it rejects with 429 are
  not recorded one by one; the rate-limit warning covers them.
- **Server, always (info and above):** every API request through one route-handler wrapper (`http.request`: method,
  route template, status, duration, project id from the route, actor, request id); errors and warnings with error name,
  code and stack frames; startup (`server.started` with the source revision as `detail_label`), applied-migration count at startup;
  database connection lost and restored, and database restarts (decision 7); backup and export started and finished;
  `backup.finished ok` means capture and verification both succeeded; verification failure has one failed completion,
  while capture contention is warning/rejected, matching the retryable service response;
  purge attempts (outcome only); bug reports sent (outcome only); verbose switched on or off.
- **Server, verbose only (debug):** database query timings per request (count and total milliseconds, no SQL text with
  values), import step timings, polling reads that are otherwise summarized.
- **Client, always:** uncaught errors and unhandled promise rejections (error name, stack frames, current view);
  failed requests (route template, status, request id, duration); React error-boundary catches.
- **Client, user actions by name:** a fixed catalogue, for example `view.opened` (tab name), `project.selected`,
  `mode.switched`, `item.saved`, `item.save_failed`, `estimate.saved`, `import.previewed`, `import.committed`,
  `baseline.created`, `export.downloaded`, `bug.report_link_opened`. Actions at info level are recorded always; finer ones
  (`filter.changed`, `pane.tab_opened`, `dialog.opened`, without their values) only while verbose is on.

### 4. Storage: one bounded table, migration assigned at implementation

Numbering coordination (2026-11-13, #110 integration): release the unused 0019 reservation to the already
implemented calculator feature (D-166 / ADR-088). The owner queued #111 last, only after other ready work;
no diagnosis migration or implementation PR exists. Assign its actual next number when implementation
starts (currently 0020; implemented as `0021_diagnostic_events` after #155 took `0020`, 2026-11-14). Diagnosis scope, retention, privacy, grants and backup policy are unchanged.

Migration `0021_diagnostic_events` (the next available number at #111 merge; #155 took `0020`) adds table `diagnostic_events` with the columns of decision 2, indexes on `time desc`,
`(level, time desc)` and `(subject_project_id, time desc)`, and the partial observation index `(time desc, id desc) WHERE action = 'database.started_observed'`, and one function
`diagnostic_events_prune()` (`SECURITY DEFINER`, owned by the migration owner, fixed `search_path`). The function takes
no arguments and deletes only rows of `diagnostic_events` that are older than **7 days**, then the oldest rows beyond
**100,000 rows** (about 50 MB at the expected row size). The bounds are constants in the function, so a caller cannot
delete newer rows. One row is always kept: the newest `database.started_observed`, whatever its age or position,
because restart detection compares with it (decision 7). 100,000 rows is a retention target, not a hard cap: the
server prunes every 10 minutes and also after a flush once 10,000 rows were inserted since the last prune (prunes never
run concurrently; inserts do not wait for them). Between prunes the table grows beyond the target only by admitted
events (decision 3: about 3,600 per minute) plus at most one buffer backlog of 5,000 after a database outage. Every read (page, status,
export, bug-report extract) applies the 7-day cut-off itself, so an expired row is never shown before it is pruned. The application role gets INSERT and SELECT on the table and EXECUTE on the function, and still has
no UPDATE, DELETE or TRUNCATE on any table. The server calls the function every 10 minutes and at startup. Retention
and the cap are fixed in V0; changing them needs a new migration.

The table is **not project history**: it has no revisions, no change sets, no project sequence and no project lock,
and nothing in the product reads it except the diagnosis page, its export and the bug-report attachment.

- **Backups exclude its data.** `pg_dump` gets `--exclude-table-data=public.diagnostic_events`, so the table definition
  is restored empty. The recovery manifest (`scripts/ops/recovery-manifest.ts`) hashes every table's rows and
  `assertStoredRecoveryFacts` compares the stored-facts fingerprint, so the exclusion must reach both: the manifest
  gains an `excludedTableData` list whose only allowed value is the constant `public.diagnostic_events` (any other entry
  fails verification, so no project table can be dropped from integrity checks this way); capture and verification
  leave that table's row content out of the fingerprint but keep its schema; after restore an explicit check requires
  the table to exist and be empty. Manifests without the field (backups taken before the diagnosis migration) parse as an empty list and
  verify unchanged. Tests: backup and restore with a populated log, and restore of a pre-diagnosis-migration backup. Project export
  (D-104) never includes it.
- **Purge (D-103).** The purge function does not touch the table. Rows naming a purged project's id contain no project
  content and expire within 7 days.
- **Update procedure (D-164 / ADR-086).** The diagnosis migration is additive; an image rollback after it follows ADR-086's "migrated"
  path like any other migration.

**Invariants.** Invariant 6 (immutable revisions): the table holds no revisions, and rows are never updated (no UPDATE
grant). Invariant 7 (history from revisions and baselines): no historical project state is stored in or reconstructed
from this log; audit events and revisions are unchanged. Invariant 9 (material mutations in a change set): writing a
diagnostic event is not a project mutation; it takes no project lock and changes no sequence, like the purge log and the
bug report. Invariant 11 (no application hard deletion): **amended** by D-165 to allow exactly the bounded retention
of this log through `diagnostic_events_prune()`; the log holds no project content (only project ids and profile names). Invariants 1 and 2 hold (the same
PostgreSQL database). Invariant 20: levels show an icon and a word, never colour alone. Invariant 22: the client-events and verbose routes are not project writes and need no profile; actor attribution is recorded only when valid.

Considered and rejected: a log file on a new volume (needs a writable volume, Compose and installer changes, and
file-based filtering for the page; the database table also keeps the "one application, one database" shape); memory
only (lost on every app restart, exactly when it is needed).

### 5. Client capture

A small client module, `src/features/diagnostics/capture.ts`, installs `error` and `unhandledrejection` listeners,
hooks the shared fetch wrapper for failed requests (it reads `X-Request-Id` from the response), and exposes
`recordAction(name, { projectId? })` for the catalogue in decision 3. It buffers events in memory (at most 200) and sends
them every 5 seconds, on `visibilitychange` to hidden and before unload to `POST /api/diagnostics/client-events`, in
chunks of at most 50 events **and** at most 28 KiB of serialized UTF-8, below the route's limits. A single event over
the byte limit loses its stack first and is dropped if still too large. Normal sends use `fetch` with the actor headers;
the hide and unload sends use `navigator.sendBeacon` with a `Blob` of type `application/json`, which cannot carry
headers, so beacon batches are stored **without actor** (documented, not inferred from the body). The tab's
`client_session` travels in each batch body.

The route applies the same browser-origin check as the write routes (Origin and Fetch Metadata after the Host
allowlist), requires `application/json`, reads at most 32 KiB, validates with a strict Zod schema (at most 50 events,
only the client fields of decision 2 without `message`, action names from the shared catalogue, unknown fields refused; every `error_*` value passes the sanitizer on the server), and applies a
global in-memory limit of 600 client events per minute for the whole server. Over the limit it answers 429 and records
one `diagnostics.client_rate_limited` warning per minute. It needs no profile; the actor headers are recorded when
present and valid. Capture never blocks the UI; when sending fails, the batch is dropped after one retry and a failed
capture is not itself captured.

### 6. Verbose switch

The server holds one verbose state in process memory: `off`, or `on until <time>`. `POST /api/diagnostics/verbose`
with `{ "on": true }` sets it to now + **30 minutes** (switching on again restarts the 30 minutes, it never stacks);
`{ "on": false }` turns it off. It turns itself off when the time passes and is off after every app restart. Each change
records `diagnostics.verbose_on` / `diagnostics.verbose_off` (with the actor when sent). Clients learn the state from
the status read (decision 7) and record debug-level actions only while it is on. The route uses the same origin check,
needs no profile and is not a project write.

**Amendment (2026-11-15, #199; records what #112 implemented, no change of intent).** (a) Decision 3's action names are
examples; the client catalogue (`src/contracts/diagnostics.ts`) is authoritative. #112 named the bug-report action
`bug.report_submitted` (not the example `bug_report.sent`); D-170 / #206 renamed it `bug.report_link_opened`. (b) Besides the global limit of decision 5 (600
client events per minute per server), the client-events route also admits at most **450 events per client per sliding
minute**; a refused batch stores none of its events and is covered by the once-per-minute
`diagnostics.client_rate_limited` warning. (c) The verbose route reads at most 1 KiB (strict `{ "on": boolean }`) and
admits at most **10 changes per client and 30 per server per sliding minute**; a refused change answers 429, changes
nothing and is recorded like any other request by its `http.request` event. All limits are in process memory and reset
on restart. (d) Render errors in the root layout are caught by `src/app/global-error.tsx`, which
installs capture itself (the layout's capture component may not have mounted) and records the same
`client.render_failed` event as `src/app/error.tsx`. docs/11 states the same values.

### 7. Database restart detection and status read

PostgreSQL reports its own start time through `pg_postmaster_start_time()`, which every role may call.

- At startup and then every 30 seconds the server reads it. The first read after startup compares the value with the
  `detail_time` of the newest `database.started_observed` event in the table; any later read compares with the previous
  value. A different value records `database.restarted` (warning, `detail_time` = the new start time) and a new
  `database.started_observed`. When no observation is stored (a new installation or a restored backup), the first read
  records `database.started_observed` and no restart. The prune function always keeps the newest
  `database.started_observed` (decision 4), so neither age nor row-count pruning removes the comparison baseline; it is
  written outside the admission limits. Tests cover a restart while the app runs, a restart during app downtime, a
  baseline older than 7 days and a baseline surrounded by more than 100,000 newer rows.
- A failed read records `database.connection_lost` once per outage; the next successful read records
  `database.connection_restored` with the outage duration.
- `GET /api/diagnostics/status` returns `serverStartedAt`, `databaseStartedAt` (or unavailable), `lastDatabaseRestart`
  (`{ at, detectedAt }` or null, from the newest `database.restarted` event within the retention window) and `verbose`
  (`{ on, until }`). During an outage `databaseStartedAt` is null and `lastDatabaseRestart` retains the last
  successfully read value in process memory (null until a successful read finds a restart). This value can be stale
  while unavailable; the next successful read refreshes it, including clearing expired history. It is read-only and cheap; the workspace polls it every 60 seconds and on window focus.

A restart is therefore detected even when it happened while the app was down, however long, provided an observation
was stored before. Without one (new installation, a restored backup, or a database outage at shutdown that kept the
observation from being flushed) the first read sets the baseline and reports no restart. A restart is detected within
30 seconds while the app runs.

### 8. The diagnosis page (UI design, D-136)

**Placement.** A separate route `/diagnostics`, like `/admin`, because the log is not project-scoped and must not
disturb workspace state. It opens in a **new browser tab** from:

- the **Help (?)** menu, a new item **Diagnosis** directly after **About ScopeΣ**;
- the About dialog, a link **Open diagnosis** beside **Copy details**;
- the restart message bar (below) when the workspace shows it.

**Layout** (the shared shell tokens of [DESIGN.md](../DESIGN.md); app bar with the wordmark only, no project switcher
or mode control, because the page writes no project data):

1. Title **Diagnosis** (`h1`) and one line: "Recent errors, warnings, requests and actions from the last 7 days."
2. A permanent info bar in the message stack (icon and words): "Anyone who can open this app can read this page. It
   records action names, project ids and profile names, never field values or file contents."
3. When `lastDatabaseRestart` is within the last 24 hours, a warning bar (icon and words): "The database restarted at
   ‹local date and time›. Changes sent during the restart may have failed; check the entries around that time."
4. A summary strip of four soft cards: **Server started** (time and release), **Database started** (time, or
   "Unavailable"), **Errors (24 h)** and **Warnings (24 h)** (counts). Counts are text; no colour-only signals.
5. A **Verbose logging** card: state in words ("Off" or "On until 14:32, 23 min left"), the button **Turn on for 30
   minutes** or **Turn off now**, and a hint: "Records more detail for everyone. Turns itself off."
6. A toolbar: **Level** (multi-select chips Error, Warning, Info, Debug; default Error, Warning, Info), **Source**
   (All, Server, Browser), **Time** (Last hour, Last 24 hours, Last 7 days; default Last 24 hours), **Action** text
   filter (matches action names), **Project** select (codes from the open project list, resolving ids on the page),
   then **Refresh**, an **Auto-refresh** toggle (every 5 seconds, off by default) and **Download log (.txt)**.
7. A dense table (TanStack Table and Virtual, newest first, cursor pages of 200 with **Load older**): Time (local,
   UTC in the tooltip), Level (Lucide icon plus word), Source, Action, Project (code, else short id), Profile, Outcome,
   Duration, Request id (copy button). Selecting a row expands a detail row with the remaining fields (route template,
   status, error name and code, stack frames, client session, server instance). Empty state: "No entries match these
   filters."
8. Accessibility as the rest of the app: native controls, labelled regions, the table as a grid with a roving row,
   keyboard expansion with Enter, compact rules below 900 px (the toolbar wraps, the table keeps Time, Level and Action
   and moves the rest into the detail row).

**Status bar.** When `lastDatabaseRestart` is within the last 24 hours, every workspace status bar shows the fact
"Database restarted ‹HH:MM›" (`.status-bar__tag` with a Lucide `RotateCcw` icon, full date in its accessible name and
tooltip) before the release line. It is a fact, not an action (StatusBar rule); the way to the page is the Help menu
and the workspace message bar. In the workspace, the same 24-hour window also shows a dismissible warning message bar
"The database restarted at ‹time›." with **Open diagnosis**; dismissing it hides it for that restart in this browser.

### 9. Export and bug-report attachment

- **Download log (.txt)** calls `GET /api/diagnostics/export` with the page's filters and saves
  `scopesigma-diagnostics-<UTC timestamp>.txt`: one JSON object per event with the fields of decision 2, newest last,
  at most 50,000 events (the response says when it was cut). Read-only, available to anyone, like the page.
- **Bug report (amends ADR-084 decision 1).** The Report a bug dialog gets one checkbox, **Attach diagnosis log**,
  **off by default**, with the hint "The last 30 minutes, up to 200 entries: action names, project ids, profile names
  and error codes; no field values." "Sent with your report" lists it when ticked. The client sends only
  `attachDiagnostics: true` and the tab's `clientSession` (a UUID; two more fields in the strict schema; an invalid
  value is refused with 400 like any other invalid field). The supplied id is correlation, not authentication. The
  **server** selects the entries: this tab's client events (only when `clientSession` is present) and all server
  events of the last 30 minutes, newest 200, warning and above first when it must cut; tests cover two tabs and appends them to the issue body as JSON Lines in a fenced code block, sized so the body stays below 60,000
  characters. The fence rule of ADR-084 decision 4 applies, so nothing in it renders as Markdown, mentions or references.
  GitHub's issue API cannot attach files, so the extract is part of the body. The issue then states how many entries
  were attached and that the full log can be downloaded from the page.

## Consequences

- **Privacy of open access (owner accepted).** Anyone who can reach the application (trusted LAN and tailnet,
  D-129) can read the log for up to 7 days: which profile names did which named actions in which projects and when,
  errors and timings. They cannot read field values, titles or files, because those are never recorded. They can turn
  verbose on for everyone (bounded to 30 minutes at a time, a modest load increase) and can send client events (bounded
  by the global limit and the 32 KiB body). A flood can push older entries out of the 100,000-row retention target;
  the rate-limit and dropped-event warnings show that it happened. This is consistent with V0, where the same people can already read every
  project, but it makes activity patterns visible. When F-008 (user accounts, after V0) lands, the page becomes an
  administrator page.
- **Bug reports can now carry activity data to github.com** when the reporter ticks the box (the existing,
  owner-approved external service). Project ids, profile names and action names then leave the installation network.
- **Hard deletion.** The prune function is the second bounded deletion path in V0 after the purge; it touches only this
  log. AGENTS.md invariant 11 names it.
- **Backups** do not contain the log; a restore starts with an empty log, which then records the restore's own startup.
- **Cost.** One insert per batch, one prune every 10 minutes and one cheap status read per client per minute. The
  request wrapper adds no database round trip to a request.
- **Limits.** Verbose state and rate limits are per server process and reset on restart. A restart is not detected
  when no earlier observation is stored (new installation, after a restore). Client events from a tab that closes during an
  outage are lost. Events dropped from a full buffer are counted, not kept.
- **Notifications** about restarts or errors (mail, push) are not part of this decision.
- **Records.** `docs/07_UI_UX_SPEC.md`, DESIGN.md / `docs/design-system/` (if new tokens or components appear) and
  docs/11 (backup exclusion, log retention, stdout format) are updated by the implementation tickets that deliver each
  part, not before.
