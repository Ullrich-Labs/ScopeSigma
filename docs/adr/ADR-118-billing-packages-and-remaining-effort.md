# ADR-118 — Billing packages and remaining effort

**Status** Accepted by the owner on 2026-12-09 (D-222, ticket #1043,
spec #1035; design interview of 2026-12-09). Amends
[ADR-104](ADR-104-project-progress-view.md) decision 5 and [ADR-115](ADR-115-progress-gantt-status-date.md) decision 1
for **Forecast at finish** only. One additive migration (0037). The customer report copy of #1035 is a later ticket
and extends this ADR.

## Context

The customer bills and reports by a short list of **billing packages** (AP-001 … AP-010 and change requests such as
CR08). Each contains many ScopeSigma work packages. The monthly report asks for a remaining-effort forecast per billing
package ("Restaufwand Prognose"). ScopeSigma had no such unit, so project managers kept a side spreadsheet.

## Decision

1. **List.** A project keeps a list of billing packages: **ID** (for example `AP-001`, at most 40 characters), **name**
   (at most 200) and an optional **Modul** (for example `CDR2`, at most 100). They are managed in Project setup: added,
   changed (ID, name, Modul) and retired. Retirement is final; nothing is deleted. IDs are unique within a project after
   trimming and ignoring case, retired packages included, and enforced by a unique index.
2. **Storage.** `billing_packages` is the stable row of each package (project, current revision pointer, lifecycle
   mirror and the current ID, name and Modul). `billing_package_revisions` holds one immutable row per change (project
   sequence, Change Set, person, time, ID, name, Modul, lifecycle). Composite foreign keys keep revisions and Change Sets
   in the package's project. Triggers reject every update and delete of a revision and validate its project sequence
   like every other revision table. Only the whole-project purge (ADR-049) removes them.
3. **Write protocol.** Adding, changing and retiring a billing package is a project mutation (AGENTS.md "Project write
   protocol"): project row lock first, open Change Set, base revision check (HTTP 409 when stale), one revision,
   conditional pointer update, audit event (`BILLING_PACKAGE_CREATED`, `BILLING_PACKAGE_CHANGED`,
   `BILLING_PACKAGE_RETIRED`) and receipt.
4. **Assignment.** `scope_item_revisions.billing_package_id` (nullable) assigns a group or a work package to a billing
   package of the same project (composite foreign key). It is part of the scope item's revision, so it is set in the
   item editor, follows the item through moves, appears in item history and is captured by baselines. A new assignment
   must name an active billing package; a revision that keeps an assignment to a package retired since stays valid, so
   a retired package keeps its past assignments readable.
5. **Nearest assignment wins.** The **effective billing package** of an item is its own assignment, otherwise the
   nearest assigned ancestor's; without one the item is **unassigned**. Moving an item changes what it inherits. The
   rule is one pure domain function (`src/domain/billing-packages.ts`).
6. **Remaining effort.** For each work package, with **planned hours** = the current expected effort of its active
   estimate (0 without one) and **hours spent** = its recorded actual effort (blank = 0):
   - without a hand-entered completion: remaining = planned − spent, never below 0;
   - with a hand-entered completion c %: remaining = planned × (1 − c ÷ 100).
   This is planned × (1 − effective completion) with the effective completion of D-221 / [ADR-117](ADR-117-automatic-completion-and-verdict-rows.md)
   (entered, else hours spent ÷ current planned hours, at most 100 %): the calculated case reduces to planned − spent.
   The calculation uses the current planned hours, not the baseline's, so it does not reuse the Progress completion
   figure directly.
   Retired work packages have no active estimate, so their remaining effort is 0; their hours spent still count.
   Arithmetic is decimal and exact; nothing is stored. One pure domain function serves the billing-package figures and
   Forecast at finish. Progress keeps comparing Complete against the chosen baseline.
7. **Billing packages view.** Progress gains a view **Billing packages**: one row per billing package that has work or
   is active (ID, name, Modul, planned h, spent h, remaining h, sums over its work packages), one row **Unassigned
   work**, a total row, and a list of the unassigned work packages with their hours. The rows add up to the total. The
   page-wide contract filter (ADR-115 decision 6) applies, using each work package's current contract type. The view
   reads the current working state and is independent of the chosen baseline.
8. **Forecast at finish (amends ADR-104 decision 5).** Forecast at finish = Σ (hours spent + remaining effort) over the
   current work packages in the contract filter, active and retired (retired: remaining effort 0, decision 6). Hours
   spent and remaining effort cover the same work packages, so booking hours on work added after the baseline does not
   lower the forecast, and the figure equals the Billing packages total under the same filter. The Hours spent tile
   keeps counting baseline work only. It no longer divides by completed hours. "vs. plan" still compares it with the
   baseline's planned hours (fix round 0 of #1043, 2026-12-10).
9. **Scope column.** The Scope grid offers an optional column **Billing package** with the effective package's ID; an
   inherited value is marked "inherited" in words, not by colour alone (invariant 20).
10. **Not transferred or copied.** Billing packages and assignments are not part of the project transfer format,
    refresh, copy between projects or a new project from a template. Existing transfer files still import. A refresh
    keeps the assignments of the items it updates.

## Consequences

- One additive migration: two tables, one nullable column with its foreign key and index, triggers, the purge
  function's table list and the integrity manifest. A rollback to the previous image is safe: older code ignores the
  new tables and the column (it writes NULL there, so an edit made with the older image drops that item's own
  assignment; the owner reassigns it).
- History shows billing-package changes and assignment changes in plain words.
- The customer report copy (#1035 item 3) builds on these figures in a later ticket.

## Alternatives considered

- **A separate assignment table.** Keeps scope revisions untouched but needs its own as-of reads, baseline capture and
  history; moving and editing an item would not show the assignment together. Not chosen.
- **Billing package as a tag or dimension.** Tags are not a substitute for core fields (invariant 19) and cannot carry
  ID, name and Modul or the nearest-assignment rule. Not chosen.
- **Remaining effort from the baseline plan.** The monthly report asks for the remaining effort of the current plan;
  the owner chose current expected effort. Not chosen.
