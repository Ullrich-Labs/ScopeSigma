# ADR-055 — Customer-ready Baseline/Delta report

Status: Accepted 2026-10-31 for owner-approved D-109 (amends the D-096 pilot-first freeze for
this feature). M7 maintenance. Dual parallel design review: claude-opus-5-5 (high) and
gpt-6-astra (high, Fast), both PROCEED WITH CHANGES, all changes applied (R1–R12). Review
comparison and code review evidence:
customer-delta-report-review.md. Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).
Amended 2026-12-10 by D-225 / [ADR-119](ADR-119-customer-report-company-logo.md) for whole-hour
display, numeric Excel cells and the optional installation logo.

## Context

A project manager must be able to hand a customer a short explanation of a baseline
comparison ("the branch increased by 2,000 hours"). The Baselines & Delta screen offers only
the Markdown evidence download (`renderBaselineReport`), which deliberately contains stable
UUIDs, ledger leg IDs, enum codes such as `NON_ADDITIVE` and internal reasons. It stays
unchanged as the evidence record.

## Decision

1. **One pure read model.** `buildCustomerReport(comparison, options)` in
   `src/domain/delta/customer-report.ts` turns an existing `BaselineComparison` (the output
   of `compareBaselines`, the single reconciling ledger) into a plain-language report model.
   It selects, labels, orders and counts existing values. It never recalculates an estimate
   and never adds amounts: every hour value it shows is a field already present on the
   comparison (`totalA`, `totalB`, `delta`, a `DeltaSummary` or a `ScopeDelta`). Branch
   amounts are never rebuilt from displayed children. Totals a reader may want to add up are
   taken from `comparison.delta`, and tests prove that each additive section sums exactly
   (Decimal) to it. The generation time is passed in (no clock in the domain). No new delta
   semantics, no schema change, no API contract change.
2. **Field allowlist (R1).** Report text is built only from: project code and name; baseline
   name, version label and creation time; metric; item titles, outline codes and paths built
   from them; discipline, Machine and tag labels; Change Set `code`, `reasonCode` (in words)
   and `customerExplanation`; and the amount fields above. `DeltaSummary.label` and `.note`
   of Change Set summaries are never used (they fall back to UUIDs and internal reasons).
   Internal reasons appear only when the PM ticks *Include internal reasons* (`internal=1`).
   Source references, snapshot sequences, revision numbers, model and lookup names/IDs,
   leg IDs and enum codes never appear. Enum values map to words; unknown codes are
   humanised (`NEW_CUSTOMER_REQUIREMENT` → "New customer requirement"). A Change Set without
   a code is shown as "No reference" with its reason, never by ID.
   Change Set codes, outline codes and names are user-entered references and are shown as
   entered; ScopeDelta does not review that wording.
3. **Delivery: HTML print view.** A server-rendered page
   `/projects/[projectId]/baselines/report?a=<id>&b=<id>&metric=<metric>[&levels=1|2|3|all][&internal=1]`
   validates its parameters with the Zod schema shared with the comparison API route, sets
   `force-dynamic`, and calls the same application service (`BaselineQueries.compare`, which
   already rejects a baseline from another project). Invalid parameters or an unknown
   baseline show a plain message page. A server page that validates, calls an application
   service and renders is handler-equivalent under the AGENTS.md code boundaries. The page
   uses fixed light colours regardless of the app theme and print CSS (A4 portrait, repeated
   table headers, rows not split, no app chrome, black on white). Printed report text is at
   least 12 CSS px (9 pt), including headings, notes and scaled chart labels (#830). PDF comes from the
   browser's print dialog. A screen-only toolbar offers *Print or save as PDF*, *Download
   Excel (.xlsx)*, branch depth, the internal-reasons option, and a hint to turn off the
   browser's headers and footers (they would print the URL, which contains baseline IDs).
   The document title holds no identifiers. The Baselines & Delta screen gets an *Open
   customer report* link (new tab) for the selected A, B and metric. No iframe
   (anti-framing policy).
4. **XLSX export without a new dependency (R10).** `GET
   /api/projects/[projectId]/baselines/report/xlsx` (same parameters) serializes the same
   report model with a small in-repo SpreadsheetML writer in `src/application/` (`node:zlib`
   deflate and CRC32, fixed sheet names, inline strings only, no formulas, no shared strings).
   It strips XML-illegal control characters and lone surrogates, escapes literal `_xHHHH_`
   sequences, truncates any cell text above Excel's 32,767-character limit with a visible
   marker, and sends `Cache-Control: no-store` with an ASCII-safe RFC 6266
   `Content-Disposition` (`filename` and `filename*`). Hour values with at most 15
   significant digits are numeric cells (Excel displays them exactly); any longer value is
   written as text so that no stored digit is lost. Workbook properties hold no identifiers.
   Strings that look like formulas stay inert inline strings.
   After the 2026-11-02 LibreOffice rendering check, every sheet prints A4 landscape fit to one
   page wide with a page-number footer; table headings are frozen and repeated on each printed
   page; text columns have fixed widths by type, numeric columns widen to their longest formatted
   value; Summary text rows span both columns.
5. **Direction and hierarchy (R4, R5).** The selected A→B direction is kept. If A was created
   after B, the report states "Baseline A is newer than Baseline B; changes are shown from A to
   B, so recorded changes appear reversed". Equal baselines show "no change". Branch depth
   and order come from `parentId` and `sortOrder` on the comparison items (B placement
   first; groups only in A sit under their A parent and are marked "removed"), never from
   splitting path text. A node that is a group in one baseline and a work package in the other
   keeps one branch row, placed where it is a group and marked "now a work package" or
   "previously a work package"; its amounts are the item's own ledger totals (the group's rollup
   on one side, the work package's own estimate on the other), so nothing is counted twice
   (N8, 2026-11-03, record). The internal evidence report's
   "Hierarchy branches" and the comparison screen apply the same rule, naming such a row by its group-side path with the same
   mark (N8b, record). The comparison screen's Work packages tab lists such a node in both directions with only its
   own estimate legs on its work-package side, "Group in A/B" on its group side and the same mark (N8c,
   record). Rows show the group title indented by depth, with moved, renamed and
   removed marks. Work packages directly under the project root belong to no branch; the
   report states this when such work packages changed.
6. **Layout (both formats).**
   - Header: project code and name, metric in words, baseline A and B (name, version label,
     creation date and time in UTC), generation time in UTC.
   - Headline: "Expected effort increased by 2 000 h, from 10 000 h to 12 000 h." with the
     three totals; signs and words carry meaning, never colour alone.
   - *Change by type*: one row per non-zero exclusive numerical driver of the ledger, in
     plain words (new work packages, removed work packages, estimates added or removed,
     changed estimate inputs, updated calculation method, updated reference values, changed
     manual adjustment, several estimate changes together, rounding, unexplained stored
     change, older quoted total compared as stored) with net hours and the number of
     distinct work packages (counted through the rows' legs). The rows add up to the total
     change, which is stated; work-package counts can overlap between rows (R3).
   - *Moved, renamed and renumbered items*: old and new place, name or code. A move changes
     branch totals but not the project total; a move together with an estimate change also
     changes the project total through that estimate change.
   - *Recorded reasons*: per Change Set in the interval, its reference, reason in words,
     customer-safe explanation (or "No customer explanation recorded"), the number of
     affected work packages and the summary's net change, labelled: "net change of the work
     packages in or under the items this change touched, from all causes – not the effect of
     this change alone; several reasons can describe the same work, do not add these up".
     Change Sets that touched only phases say "no effect on work-package hours" (R2).
   - *Branches*: hierarchy rollups to a chosen depth (default 2 levels; 1, 2, 3, all),
     labelled "a branch includes its sub-branches – do not add rows".
   - *Disciplines* and *Machines*: additive, each states that its rows add up to the total
     and that an item whose discipline or Machine changed appears under both values.
   - *Tags* (only if present): labelled overlapping.
   - *Changed work packages*: code, title, branch, what changed in words, A h, B h, change
     h and its recorded reasons (Change Sets that revised that work package itself);
     largest absolute change first, then edits without an hours effect (shown as 0).
7. **Notes printed with the report (R6).** Material limitations are printed in plain,
   identifier-free words, derived from structured comparison data rather than warning text:
   older quoted totals compared as stored (no cause breakdown); unexplained stored value
   changes; an outline code used for several items or for different items in A and B;
   work packages with several Machine values, counted once in a combined bucket without any
   split between machines. If `comparison.reconciled` is false the report shows, also in
   print, "Totals do not reconcile – do not hand out this report". A screen-only notice
   counts the comparison's technical warnings and points to the evidence download; for
   contingency, commercial buffer and quoted effort it also reminds the PM that these are
   commercial values.
8. **Numbers.** Exact stored values with the screen's formatter (`formatExactHours`:
   grouped, trailing zeros removed, no rounding), so every total equals the comparison
   view's text.

## Verification

Unit tests over ledger fixtures: totals equal the comparison; driver, discipline, Machine and
changed-work-package changes each sum exactly to `delta`; rendered HTML and XLSX contain no
UUID and no enum-code pattern for a fixture without user-entered codes; null Change Set code
and explanation; overlapping and group-level Change Sets; move plus value change; multiple
Machines; quoted-total fallback; reversed A/B; not-reconciled banner; XLSX ZIP structure,
CRC, escaping, control characters, formula-like strings and large values. E2E: report totals
equal the comparison view's totals text; desktop 1440×900 and compact 1280×720; print-media
rendering and a Playwright PDF; XLSX download.

## Limits

- Phase allocations, resource (FTE) demand, calculator profiles and component breakdowns
  are not in the customer report; the comparison screen and the Markdown evidence report
  keep them.
- PDF depends on the browser's print engine; no server-side PDF is generated. Browser
  headers and footers are a print-dialog setting the page cannot reliably disable.
- The view has the same access as the rest of the LAN application (no authentication,
  D-097).

## Amendment 2026-11-05 — D-137 / ADR-075

The Baselines tab's **Open customer report** link moves into its **Export ▾** menu ("Open customer report ↗", new tab, same A, B and metric), next to Download comparison report (.md) and Download resource CSV. The report page itself is unchanged. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
