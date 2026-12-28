# F-010 Calculators view — approved design (D-145 / ADR-079)

Design owner: Claude Opus 5.5 (orchestrator, D-136/D-138), 2026-11-08. Implementation follows this design;
choices not fixed here follow docs/DESIGN.md, `docs/design-system/` and the existing Plan view. Read-only first step only.

## 1. Placement and shell

- Fifth tab **Calculators** after Plan in `nav.primary-nav` (same button pattern, `aria-pressed`, disabled without a
  project, guarded by `editor.guard(...)` and `editor.end()` exactly like Baselines/Plan).
- New `ViewState.mode` value `"calculators"`. It is a **read-only view**: it pauses Edit (the existing "Edit mode is
  paused in this read-only view…" bar and disabled mode control behave as on Plan), renders **no docked details pane**
  (its open state is kept for the return) and keeps the Edit choice and Change Set for the return (D-100).
- No new global shortcut; Help → Keyboard shortcuts unchanged. F6 region cycle: the versions table is the `grid` stop.
- Status bar (`ViewStatus`): `n calculator versions · m lookup versions`, then the existing revision line.

## 2. Frame (same order as Plan)

1. `h1.sr-only` "Calculators".
2. Message stack info bar (`MessageBar tone="info" role="note"`):
   "Read-only. Published calculator versions never change; a formula change is a new version."
3. Summary bar (`dl.summary-bar`, `summary-tile`s): **Versions** n · **Offered for new estimates** n ·
   **Historical** n · **Lookup tables** n (lookup set versions).
4. Content grid: two cards side by side, `grid-template-columns: minmax(0, 5fr) minmax(0, 7fr)`, gap `space-16`;
   stacked (one column) below 1100px. Both cards use the Plan card style (`surface`, `control-line`, `radius-xl`,
   no shadow) with a `grid-toolbar` header.

### Left card — "Calculator versions"

- Toolbar: title "Calculator versions" (`plan-card__title` style) and a Refresh icon button at the end
  (`aria-label="Refresh calculators"`, `aria-disabled` while fetching, spinning RefreshCw) — same as Refresh plan.
- `table.detail-table` (or the grid table classes if they fit better) with caption (sr-only allowed)
  "Calculator versions". Columns: **Calculator** (row header, family name) · **Version** · **State** ·
  **New estimates** · **Used here** (right-aligned, tabular; header `title`/sr text "Current estimates in this project") ·
  **Published** (date `YYYY-MM-DD`).
- Order: family name, then version descending (newest first).
- Row selection: the row header holds a full-width button (`aria-pressed` or `aria-current="true"` for the selected
  row) that selects the version; selected row uses `surface-selected` + `selection-bar` + weight 650, like the
  Scope grid (never colour alone). Initial selection: the first version offered for new estimates, else the first row.
  Selection persists in the per-project view state while switching tabs (reuse `selectedId`-style storage only if it
  does not interfere with the Scope selection; otherwise a separate field, e.g. `calculatorVersionId`).
- **State** text: Published / Retired / Draft (plain words; `Tag` component neutral style allowed, words carry meaning).
- **New estimates** text: "Offered" or "Not offered" (second line or `muted` suffix "historical").
  Same rule as the estimate editor (`requireManagedModel` / editing snapshot `editable`).

### Right card — "Version details"

- Toolbar title: `<family name> · <version>`.
- Facts (`dl`, two columns of label/value, `caption` labels in `text-secondary`):
  State · For new estimates ("Offered" / "Not offered — historical, read only") · Published (date/time and
  published-by display name; actor name only, never assurance labels) · Implementation reference (`code`, mono) ·
  Used by (`n current estimates in this project`).
- Section **Inputs** (`h2` `section-heading`): table Input · Type · Required (Yes/No) · Allowed values or range.
  Built from the stored `input_schema_json`: labels from `src/shared/calculator-input-labels.ts` (fallback: the key),
  type in plain words (Text, Number, Whole number, Yes/no, Choice), enum values joined with `, `, numeric
  min/max as "0 to 100" or "≥ 0", pattern/format as stored text. Unknown schema shapes show "See stored definition".
- Section **Output components**: table Component (manifest label) · Measure (plain metric category) · Rule (plain
  policy). Allocation targets listed below as "Phase allocation applies to: …".
- Section **Rounding**: plain list from `rounding_manifest_json` (key → value in words where obvious, otherwise the
  stored value in `code`).
- Section **Lookup tables used**: one row per lookup version the calculator uses (name · version · state · entries n)
  with a `details` "Show entries (n)" disclosure holding an entries table (columns from the entries' input/output
  keys, in `sort_order`, numbers tabular/right-aligned). A calculator without lookups says "No lookup tables."
- Disclosure **Stored definition (JSON)** (`details`, collapsed): mono `pre` of the version's id, input schema,
  component manifest and rounding manifest exactly as stored (evidence; identifiers allowed here only).

### Below the cards — "Lookup tables"

- `section` with `h2` "Lookup tables": table Name · Version · State · Entries · Used by calculators (names/versions),
  each with the same "Show entries" disclosure. Includes RETIRED and DRAFT lookup versions.

## 3. States and data

- Loading: `StatePanel` "Loading calculators…" / "Reading stored calculator versions."; error: `role="alert"`
  `StatePanel` "Calculators could not be loaded" with Retry; empty: "No calculator versions yet" /
  "Built-in calculators are added when a project is created."
- Everything is read-only: no buttons other than Refresh, row selection and disclosures. No create/edit/publish/
  retire/copy/compare controls, and no disabled placeholders for them.
- One read-only route `GET /api/projects/{projectId}/calculators` → application query service →
  contract `src/contracts/calculator-catalogue.ts`. Unknown project → same not-found response as the plan route.
  Definitions are global; only `usedByCurrentEstimates` is project-scoped (same definition of "current estimate"
  as the Scope workspace: current revision of an active estimate on this project's non-retired work package).
  Read in one consistent snapshot (`REPEATABLE READ READ ONLY` or the pattern the plan/scope queries use); no lock,
  no write, no receipt.
- Response returns stored values unchanged (strings for decimals, ISO timestamps); the client formats.

## 4. Widths and themes

- Must work at 1920×1080 and 1280×720 in light and dark: no horizontal page scroll; wide tables scroll inside a
  `role="region"` `tabIndex={0}` wrapper with an aria-label (Plan pattern). Text sizes per docs/DESIGN.md (12.5px cells,
  11.5px headings). No new colour tokens or hues.
