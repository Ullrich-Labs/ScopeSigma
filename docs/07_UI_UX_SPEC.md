# 07 — V0 UI and UX Specification

## D-137 workspace redesign (ADR-075)

Accepted by the owner on 2026-11-05; delivered in releases R1–R4
([plan](archive/planning/UI_REDESIGN_PLAN.md), [ADR-075](adr/ADR-075-workspace-shell-and-details-pane-redesign.md)).
**ADR-075 is normative. Where a section below conflicts with it, ADR-075 wins.** The sections
below still describe the shipped UI until the slice that implements each part updates them.
Until a release ships, the live application keeps the previous UI.
D-143 / [ADR-078](adr/ADR-078-walkthrough-keyboard-and-editing-shortcuts.md)
amends the mode control, keyboard help and editor defaults below; the
[design note](planning/V0_KEYBOARD_AND_MODE.md) defines these changes.

- **Shell.**
  - App bar: wordmark, project switcher, split mode control "Viewing / Editing" with a separate "Mode options" chevron, Help (?), Settings
    (gear), avatar.
  - Tabs **Scope · Estimates · Baselines · Plan · Calculators**.
  - Then: message stack; toolbar, summary bar and grid; full-height details pane; status bar.
  - Every tab keeps an sr-only `h1`.
- **Menus.**
  - Help: Guided tour, User manual (new tab, #767), Keyboard shortcuts, Field help on/off, About, Diagnosis (new tab).
  - Settings: Theme, Download backup.
  - Avatar: Your name.
  - Project switcher: Show hidden projects and Visibility history; in Edit also New project,
    Import project, Refresh from file and Hide/Unhide.
  - Export ▾: read-only exports only. The launcher labels change; file names, file content and
    notice wording stay.
- **Tabs, toolbar and summary** (delivered in slice 5).
  - Tabs **Scope · Estimates · Baselines · Plan · Calculators** without dividers or icons; the active tab has
    accent text, a tinted background, a 3px underline and heavier weight. The "Engineering scope
    & effort" caption is removed.
  - On Scope and Estimates the visible page-title row ("Project scope" / "Calculation review",
    project name, Export, Snapshot badge, Refresh) is removed. Each tab keeps an sr-only `h1`
    ("Scope", "Estimates"); the grids are named the same. The project name is in the project
    switcher and **Saved state n** in the status bar. The tour anchor `practice-scope` is the grid
    region. Baselines drops its title row too (slice 13b, see "Baselines"); Plan uses the shared frame
    (slice 13c, see Plan view).
  - Content order: message stack, slim summary bar, then one card with the grid toolbar (which holds
    Filters ▾ and the filter chips since slice 11) and the grid.
  - Grid toolbar, one row at 1280 px and wider: **Search scope**; **Expand all** and **Collapse
    all** as icon buttons (accessible names and tooltips keep the words); on Estimates the
    calculator **Profile** select and Inputs/Components/Results/All; **Filters ▾** and the filter
    chips (or the no-filters hint); at the right, in Edit, the Edit commands, then **Refresh** (icon)
    and **Export ▾**. Estimates (slice 13a): where its toolbar does not fit on one row, the divider
    before Filters ▾ becomes the row break. Beside the details pane at 1280 and 1440 px (grid column about
    700–1180 px) that gives exactly two rows: search, Expand/Collapse, Profile and
    Inputs/Components/Results/All; then Filters ▾, chips and the right-hand tools. Narrower columns
    (compact windows, phones) wrap freely, with the divider before Profile hidden, so no row starts with
    a divider. Toolbar and app-bar menus (Filters ▾, Export ▾, Add ▾, Help, Settings, …) open in the top
    layer at their trigger and stay inside the viewport: right-aligned with the trigger, shifted in from
    the window edge, below the trigger or above it when it fits better, scrolling inside when neither side
    is tall enough.
  - **Export ▾** offers **Project file (.json)**, **Export to Jira…** (see "Export to Jira") and **Export to MS
    Project…** (see "Export to MS Project") on Scope and Estimates. A separate **Import** menu offers **Read logged effort from Jira…** in Edit.
    Below 1440 px its FileUp icon shows the **Import** name on hover and keyboard focus.
    Estimates also offers **Visible rows (.csv)** for the current filtered, expanded rows. File names, content and
    notices are unchanged. Busy, the trigger reads **Exporting…** and focus returns to it. On
    Baselines, Export ▾ holds the comparison exports instead (see "Baselines").
  - In Edit, **Add ▾** offers **Group under selection** and **Work package under selection**
    (when a row is selected; the target group is shown: the selected group, or the selected work
    package's group) and **Group at top level** / **Work package at top level** (directly under
    the single root group, or "as the project root" when none exists). **Phases** (formerly
    Manage phases) and **Project setup** follow. They need current editing information; without a
    chosen Change Set they open the Change Set chooser first and then continue (slice 8). The former "Edit selected
    item", "Edit selected estimate" and "Retire selected item" toolbar buttons are removed: open a
    row and use the details footer (**Edit item**, **Edit estimate** / **Create estimate**,
    **Retire item**). **Details** at the end of the toolbar (after Export ▾) opens and closes
    the docked details pane (`aria-pressed`); closing keeps the selection. Plan renders no pane
    and no toggle.
  - Summary bar: **Work packages** (n / m), **Expected effort** and **Quoted effort** in hours
    ("· partial" while totals are incomplete), **Estimate coverage** as a percentage (rounded
    down), "n of m" and a bar that only repeats that text, and **FTE demand** with its popover
    (the bucket count, or "No FTE assignments"). Filtered views keep their "Matching" / "Filtered"
    labels. No "+10%" or buffer label.
- **Edit.**
  - The amber bar "Editing as <name> · Change Set <code> · Change" replaces the Editing chip and
    stays visible while Edit is active (delivered in slice 8; see "Change Set chooser and item
    editor in the pane").
  - Both halves of the mode control are disabled with a visible reason in Baselines, Plan, Calculators and for archived
    projects. Its accessible name contains its visible label.
- **App bar, menus and amber bar** (delivered in slice 3; the bar's Change Set part in slice 8). The
  mode, Help, Settings and avatar menus, the amber editing bar ("Editing as <name> · Change Set
  <code> · Change") and the menu keyboard and focus rules are
  specified in "Application shell", "Required local profile", "About ScopeΣ", "M6 implemented
  editing workflow", "Appearance" and "Field help" below.
- **Project switcher** (delivered in slice 4). It replaces the native project select and the
  separate Show hidden projects checkbox; see "Application shell" and "Hidden projects and Super
  admin" below.
- **Details pane.**
  - A labelled non-modal region "Details" that never traps focus. F6 cycles app bar → tabs →
    message stack (with the amber bar's Change) → toolbar → grid → pane → status bar. It
    replaces the item drawer and hosts the item, estimate, retirement, phase and Change Set editors,
    Baseline details and Contributions.
  - Widths and splitter: ADR-075 §3. Viewing starts at 560 px (minimum 400 px). The estimate
    content is capped at 720 px; other editors use 900–960 px with container reflow down to about
    640 px. Splitter keyboard rules and per-activity widths (`scopesigma.detailsPane.layout.v1`
    `{viewWidth, estimateWidth, wideWidth, open}`) are in ADR-075 §3.8.
  - Pane states (closed, open without selection, loading, error, unavailable, viewing, Change Set
    chooser, editing, unknown outcome, read-only after profile loss) and their transitions are in
    ADR-075 §3.4–§3.5. Filters and search never close the pane; a selected row hidden by filters
    shows "Hidden by current filters".
  - D1: below the fitting width the pane becomes a full-width view with "Back to grid".
  - Delivered in slice 7 (viewing), slice 8 (Change Set chooser, New Change Set and the item
    editor), slice 9 (the estimate editor) and slice 10 (the phase list, the phase editor and the
    retirement review; Project setup stays a guarded modal write): see "Details pane (item details)",
    "Change Set chooser and item editor in the pane", "Estimate editor in the pane" and "Phases and
    retirement in the pane" below.
- **Pane footers.** Every pane activity uses the D-135 pattern: fixed header and footer, scrolling
  body, Preview/Validate → Cancel → Save/Confirm with 9px gaps, each action once.
- **Editor session and guard.** One editor at a time with a captured base, Change Set and request
  ID. Every path that leaves or replaces the editor is guarded (Keep editing / Discard and continue;
  never saves on navigation):
  - inside the pane: the inline confirmation;
  - from outside the pane: a small modal;
  - running operations block transitions with a visible busy reason; an unknown save outcome and
    profile loss or change follow ADR-075 §4.7–§4.9;
  - after save: the saved details tab, with Edit kept and **Saved.** shown;
  - focus and Escape order: ADR-075 §5.
- **Retained modals.**
  - Your name, About, Download backup, tour start, Hide and Purge confirmations, Create baseline,
    New project, Import project, Refresh from file and Project setup.
  - The full-value cell dialog and the guard confirmation.
  - Their D-135 footers are unchanged.
- **Filters** (delivered in slice 11; ADR-075 §6–§7).
  - On Scope and Estimates only, **Filters ▾** in the grid toolbar (after Expand/Collapse and, on
    Estimates, the profile and display controls) lists every filter with its selected-value count;
    on Scope, header funnels on the matching columns are shortcuts to the same checklists. Estimates
    shows different columns and has no funnels; Filters ▾ and the chips keep full access there.
  - Filters, in toolbar and column order: Estimate (None / Direct), Validation (Ready / No estimate /
    Warnings), Department/Expertise, Contract type, Machine, Resources, Phase (allocations or resources), Features, Status.
    The six assignment and classification filters also offer **Unassigned**. Contract type offers
    **Fixed price**, **Effort based** and **Not set**. Direct covers any
    stored estimate, whatever its calculator (Legacy PSP included); the checklist says so. The Phase
    filter matches allocation or resource phases; the Phases cell is unchanged.
  - Each checklist is a non-modal dialog "Filter <name>": **(Select all)**, every value held by the
    project's work packages (used retired choices marked "· Retired"), then Cancel → **Apply**. OR
    within a filter, AND across filters, search and the Estimates calculator profile; only work
    packages match, groups stay as context. Values come from all work packages and do not cascade.
    Every offered value checked means "not filtered", also when a value that is no longer in the
    project is still checked, so a value added later is not hidden; Apply is disabled with "Select at least one value."
    while nothing is checked. Enter on a value applies.
  - Active filters show as chips in the toolbar, "Department/Expertise: Software, Engineering": the chip edits
    its checklist, × ("Remove filter Department/Expertise: Software, Engineering") removes it, and **Clear all**
    (formerly "Reset filters") removes every filter; search has its own clear button. With none
    active the toolbar reads "No filters. Use the column headers to filter." (Estimates: "No
    filters. Use Filters to filter."), shortened to "No filters." or omitted when the toolbar has no
    room for it, never cut off. Chips stay on one line: they shorten with an ellipsis (full
    text in the tooltip and the accessible name) and scroll sideways. A selected value that a refresh
    removed from the project stays as "<value> (not in project)" in its chip and checklist until
    removed. Filters are client-side view state per project, never stored or sent to the server,
    and lost on reload. **Show missing** sets Validation to No estimate and keeps the other filters.
  - Keyboard: the funnels share one Tab stop in the header row (←/→, Home/End move between them;
    Enter, Space or Alt+↓ opens). Opening focuses (Select all); ↑/↓ move between values; Tab stays in
    the open checklist; Escape, Cancel or Apply close it and return focus to the funnel, chip or
    Filters ▾ (to Filters ▾ when the trigger is gone). Focus moving elsewhere (F6, a press outside)
    closes it without a change and without moving focus back.
    Funnels state `aria-expanded` and are named "Filter Department/Expertise (1 active)". Header "?" help shows
    on hover or keyboard focus within the header cell and stays in the Tab order (always visible on
    devices without hover; Field help off removes it). The D-092 resize separators keep their own
    shared Tab stop. A focused header control (funnel, help, separator) or cell control is scrolled
    out from under the pinned Outline/title columns. Default widths of the filtered columns fit the
    label, help and an active funnel; below 104 px a filtered column's header hides its label and
    funnel count (the filled funnel stays) so help and funnel keep separate targets down to the
    56 px minimum. Header help is 24×24 px; funnels stay at least 24×24 px,
    passing by size. Normal filtered headers retain their gaps; below 104 px the left
    padding and gap are zero and the right padding is 8 px: 24 + 24 + 8 = 56 px.
    Targets, including the neighbouring strip, never overlap; the header stays 38 px.
    No spacing claim is made. Fit-to-content includes the funnel. The 8 px column resizers use the
    WCAG 2.5.8 Equivalent exception through the Columns dialog (#124).
  - Filters and search never close the pane or the editor and are not guarded.
- **Grid** (delivered in slice 12, 2026-11-06). Outline header (not "#"); units in brackets in the
  headers: **Expected (h)**, **Quoted (h)**, and in Estimates every hours or percent column ("Buffer (h)",
  "Reuse (%)"); the Visible rows CSV keeps its stored " · h" headers (exports unchanged). Header field
  help names the header label. Tree: a chevron and a folder icon (open while expanded) on groups with a
  work-package count badge, a file icon on work packages, and one indent guide per ancestor level
  (decorative; the level is in `aria-level` and the outline code). Empty Department/Expertise, Machine,
  Resources / FTE, Phases, Feature markers and Status show a muted "—" read as "Unassigned" (the filters'
  word), except a group's Phases and Resources / FTE, read as "Not applicable" (groups own neither); an unestimated work package shows Estimate **None** and a muted "—" read as "No estimate" in
  both hours columns. A partial group total carries a warning mark named "Partial total". Entered
  values (discipline, status) are shown exactly as entered (D-111). A 3 px bar at the row's left edge
  marks the selected row (accent; it also keeps the double-underlined title and `aria-selected`) or,
  otherwise, a row whose Validation says "n missing", "No estimate" or "n warnings" (attention stripe);
  Estimates has no Validation column, so a striped Estimates row also shows "⚠ n warning(s)" after its title
  (display only; the CSV is unchanged). Both bars reach 3:1 against the row in both themes and stay when
  saved widths unpin the Outline column. The group count badge has its own surface and border. Grid text is 12.5 px (headers 11.5 px); the 38 px
  virtual row height, D-092 column resizing, header help and funnel Tab stops are unchanged. The
  attention stripe, selection bar and coverage bar only repeat text already shown (invariant 20).
- **Short windows** (≤ 560 px tall, for example 640×360 = 1280×720 at 200 % zoom; ADR-075 amendment
  (e), slice 12). The Scope/Estimates summary becomes one compact line (label beside value; the coverage
  bar is hidden because the percentage and "n of m" stay as text), and the content column scrolls
  vertically while the grid keeps its heading plus at least three rows. Keyboard focus entering the grid
  scrolls the whole grid into view; a pointer click never moves the content. Since slice 13a the same
  rules apply below 640 px window width (phones). Baselines follows the same column scroll in these windows (R3
  release review): its card grows to its content instead of scrolling inside a few-row window. Other windows
  are unchanged. At ≤ 320 px height (400 % zoom, WCAG 1.4.10, #122), the page scrolls, chrome scrolls
  away and messages and content share one viewport-tall scrolling column; the message stack is uncapped. A
  full-width details pane gets its own viewport below the messages, and opening it from the keyboard scrolls the pane
  and its focused tab into view.
- **Status bar** (delivered in slice 2). One bar at the bottom of every workspace tab replaces the
  Scope/Estimates table footer and the build footer:
  - start: the tab's summary. Scope: "n rows · whole project" or "n rows · filtered". Estimates
    (slice 13a): "n rows · <profile>" or "n rows · <profile> · filtered" (the profile alone is not a filter). Baselines: "n baselines · Comparing A to B · metric" (pair and metric only once the selected
    comparison has loaded; not while it is pending or failed). Plan: "n phases · m not scheduled". Calculators: "n calculator versions · m lookup versions";
  - end: "Saved state n" on Scope and Estimates ("Refreshing…" while the scope is read
    again), Hidden and Archived when they apply, the mode (Viewing, Editing, or Editing paused in
    Plan, Progress, Staffing and History while the Edit session is kept), the recent database-restart fact
    (see Diagnosis C below), then **‹release› · rev <short>**, absent
    until `/api/about` answers (D-091);
  - it never claims "up to date". The saved state button explains the number on hover, focus or tap. Slice 5 removed
    the visible page title row and its Snapshot badge.
- **Message stack** (delivered in slice 2). One labelled region "Messages" of message bars under the
  tabs. Each bar has an icon and text, so colour never carries meaning alone; info, warning and
  error tones use the message tokens.
  - Layout: the incomplete-totals warning is pinned and always visible; all other bars sit in an
    area capped at three bars that scrolls internally (a keyboard stop while it overflows), so
    concurrent messages never take the grid's minimum height. On viewports up to 820 px high the
    pinned warning and one row of that area share a line. Error bars lead that area (the view's
    errors, then the shell's), and a newly shown error scrolls the area back to its start, so an
    error is never hidden behind an info bar (slice 8, R1 follow-up).
  - Announcements: save, refresh, export-warning, incomplete-totals and editing-freshness messages
    use persistent polite live regions that contain the message text only; failures are alerts and
    the historical note is a note, each on the text only. Action and Dismiss buttons stay outside.
  - Focus: when Dismiss, Show missing or Retry closes or changes its bar, focus moves to the next
    bar's first control, else the previous bar's, else the active tab; a re-enabled Retry gets focus
    back; focus is never moved once the user has put it elsewhere.
  - It holds:
    - save notices ("Saved.", project created/imported, baseline saved; live `role="status"`, the
      guided tour's `save-notice` anchor) and the project refresh notice, each dismissible;
    - export notices: the size warning in the polite live region and export failures as alerts,
      with export wording unchanged;
    - editing freshness: "Refreshing editing information…", "Editing information is behind the saved
      change" with Retry, and background read failures with **Retry editing**. Initial
      editing-information loading and failure states remain visible above the workspace;
    - Edit paused in Plan, Progress, Staffing and History (info);
    - the historical-phase notice (warning, `role="note"`);
    - while totals are partial on Scope, a non-dismissible warning "**Totals are incomplete.** n of
      m work packages have no estimate." with **Show missing**, which applies the validation filter
      "No estimate" (the button is hidden while that filter is applied). The summary tiles keep their
      "partial" labels;
    - on Estimates, the rollup note as an info bar, shortened in slice 13a to fit one line at 1280×720
      beside the pane: "Groups sum <profile> estimates only. Values are stored results; click one for its
      trace." The profile-scoped summary carries the rest: "Work packages with <profile> n / total" (the
      total is every work package in the project, so the unestimated remainder stays visible), "Expected
      effort · <profile>" and "Quoted effort · <profile>" (the profile's estimates only; R3 release review),
      ("Filtered …" and "Matching work packages with <profile>" only for the user's own search and filters), and FTE demand for the profile's work
      packages. Estimate coverage is a Scope tile only: within one profile every work package has an estimate.
- **Preserved.** D-133/D-134/D-135 entry, precision, estimate layout and footers; the import
  readiness flow (not changed while the owner's import-footer retest is pending); field help;
  guided tour; plain-language glossary.

## D-113 project choice editing (ADR-059)

Project setup offers Rename and Retire on existing tags, dimension values and resource types.
Each saves separately with the selected open Change Set. Rename preserves old baseline labels;
retirement is final, requires acknowledgement, and reserves the retired name. Technical keys
and dimensions stay fixed. Staged additions must be saved or removed before editing existing
choices. Field help explains both actions. Stale values offer reload; duplicate names identify
the field. Pickers omit retired choices except carried selections; filters retain used retired
choices. The word **Retired** accompanies their label, independent of color.

## D-089 phase context (ADR-045, M7 maintenance)

Working allocation/resource labels, dates and demand refresh together after phase saves,
without an item save. Editors observe the effective phase context; unchanged rows retain
saved pins. A changed association with stale context returns 409; unrelated saves can
carry unchanged pins across a phase edit. The FTE popover shows the effective phase's
Change Set, reason and sequence. Labels use names and readable revision numbers; full
UUIDs appear only in explicit evidence details.

Creation drafts also retain their fields after a phase-context 409. A phase-specific
conflict panel offers Reapply proposed changes even though the estimate or work package
has no saved revision yet. Reapply reloads phase choices and maps the draft's allocations
or resource requirements to the fresh current revision by stable phase ID. It clears
the conflict without saving. Review and save deliberately; estimates require a new
successful preview before Save becomes available. Phase-scoped qualitative resource
requirements follow the same recovery; requirements without a phase stay unassigned.

Resources in Baselines use one stable resource/phase row with A/B revision,
name, date and duration annotations and each side's resolution mode. Exact legs remain
available. The non-authoritative legacy pinning-effect bridge is
`L_A + E_A + (C_B − C_A) − E_B = L_B`; UI, CSV and Markdown expose the same values.
Unknown durations stay unknown. Duration changes never rescale effort/allocation hours.
Historical working sequence views visibly warn that re-resolved demand can differ from
what appeared before upgrade; baselines remain the formal record. Phase retirement and
scheduling remain deferred. See [ADR-045](adr/ADR-045-phase-allocations-follow-current-phase-revision.md).
This supersedes earlier working-state/pinned-bucket language below.

## Plain language (D-111, M7 maintenance)

User-facing labels use plain wording from one presentation glossary
(`src/shared/plain-language.ts`; delta wording is shared with the customer report).
Only known system enums are translated (item kind, lifecycle, retirement reason, source,
selection, Change Set reason, metrics, delta causes, phase resolution). Commercial mode
uses calculator-specific wording ("Likely effort · no buffer" / "PERT effort + buffer";
"Entered effort · no buffer" / "Entered effort + buffer"; "Expected effort · no buffer" /
"Expected effort + buffer" for Service and Admin duration), identical in the editor, field
help, review grid, details pane, History and conflicts. User-entered values (titles, codes,
statuses, tag categories, explanations) and human server sentences are shown exactly as
entered. Overlapping summaries (tags, Change Sets) say so in words instead of
`NON_ADDITIVE`. Stable, revision and Change Set IDs, warning codes and raw evidence sit in
collapsed **Technical details** disclosures, never as the primary label. Error codes
without a sentence map to a plain sentence; lock timeouts always read "The project is
busy. Try again in a moment." Exports (Markdown evidence, CSVs, transfer file, customer
report) are unchanged. Inventory and glossary:
plain-language-inventory.md.
Labels quoted further below may predate this pass; the UI and field help are current.

## Product character

ScopeΣ is a desktop-oriented engineering tool. It should feel faster and clearer than the Excel workbook, not like a generic dashboard or card-based project-management product.

The primary surface is a dense but controlled hierarchy grid with a docked details pane.

## Branding

Header wordmark:

```text
ScopeΣ
```

The header shows the wordmark only; its brand group's accessible name is "ScopeΣ" (D-150,
2026-11-10). No maker label or byline appears anywhere: D-162 (2026-11-12) also removed
"by Ullrich Engineering" from the posters, the quick start manual, README and docs/PRODUCT.md. The browser-tab icon uses the static
App Router `icon.svg` convention: a purple sigma on
a dark rounded square, readable on light and dark tab strips.

## Application shell

Recommended primary navigation:

```text
Scope | Estimates | Baselines | Plan | Calculators
```

The app bar (D-137 / ADR-075 slice 3) contains, after the unchanged wordmark:

- the project switcher (slice 4, below);
- on the right, the split mode control **Viewing / Editing** with its **Mode options** chevron, the
  **Report a bug** icon button when the new-issue URL is valid (D-170, below), the **Help (?)** menu (Guided tour, **User manual**,
  Keyboard shortcuts, Field help on/off, About ScopeΣ, Diagnosis), the **Settings** (gear) menu (Theme: System default /
  Light / Dark; Download backup) and the avatar menu (initials, or a person icon before a name
  is set; it shows the name, the local-name line and **Your name**).

**User manual** (#767) opens the project manager manual in a new tab from the app's one fixed address,
`/manual/pm-manual.html`. It is the built, self-contained HTML manual; `docs/manuals/build.py` writes this served copy to
`public/manual/` whenever it builds `pm-manual` (or alone with `served-manual`), so normal and release-bundle images serve
it unchanged. Links to the other manuals in that copy point at the source repository, because the app serves only this
manual. In signed-in mode it needs a signed-in session, like every other page.

**Compact shell (ADR-075 §3.9 amendment (d), slice 9).** The compact rules apply only below 900 px
window width or at ≤ 560 px height. Below 900 px the app bar stays one 56 px row: the wordmark is
unchanged, the
project switcher keeps at least 120 px with its code (and below 720 px its Hidden/Archived tags)
visually hidden but kept in its accessible name (Hidden/Archived also show in the status bar), and the
disabled-mode reason wraps. Below 640 px the status group takes a second row and the tabs tighten; the
status bar items, the amber bar's Change Set part (its own line under "Editing as …"), the message stack
(pinned warning and other messages stacked, each full width), message-bar actions and the toolbar's Edit
tools wrap, so the page never scrolls sideways at 320–425 px (ADR-075 §4 item 13). At
≤ 560 px height the tabs (32 px), the amber bar and the status bar (18 px) are slimmer. This keeps a
usable editor body at 640×360 (1280×720 at 200 % zoom). The compact rules leave the shell at 1280×720 and
1440×900 unchanged; the shell heights (app bar, tabs, status bar) did not change with the #764 type scale (13px
rows, menus and fields, 12px supporting text).

Menus are disclosure buttons (`aria-expanded`, `aria-controls`) with a labelled group of native
buttons and radios, not ARIA menus. Opening a menu moves focus to its first item; ↑/↓, Home and
End move between items (wrapping); radios keep their native arrow keys; Escape closes the menu and
returns focus to its trigger, before any other Escape handling (during the guided tour it closes the
menu and leaves the tour step unchanged); Tab out of the menu or a pointer press outside closes it,
except presses in the guided tour card (D-137 amendment to ADR-075 §5.6). Retained modals
(About, Download backup, Start guided tour, Your name) open from menu items and return focus to the
menu trigger. The avatar trigger's name is "<initials>: profile" ("Profile" before a name is set);
initials are the profile's optional initials as entered, otherwise the first letters of up to two
name words.

The **project switcher** (D-137 / ADR-075 slice 4) is a button showing the selected project's
name first, then an outlined code chip and **Hidden** / **Archived** text tags
(also shown in the status bar). A long name can end in an ellipsis, with the full name
available as a tooltip. The trigger's accessible name is "Project: " followed by the
full name, code and tags. It opens a labelled group "Project switcher" containing:

- the **Projects** listbox: names, code chips and tags occupy aligned columns. A name
  that ends in an ellipsis keeps its full option text and tooltip. Focus moves to the
  listbox and `aria-activedescendant` names the
  active option (the current project when it is listed; when the list changes, a vanished active
  option falls back to the selection). ↑/↓ move without wrapping, Home/End jump, typing finds a
  project by name or code (a repeated letter cycles; Space is part of a type-ahead in progress),
  Enter, Space (with no type-ahead in progress) or a click selects. The active option shows a focus
  ring whenever the listbox has focus. Selecting closes the popup and returns focus to the trigger;
- **Show hidden projects** (On/Off toggle, stored per browser under the D-102 key) and
  **Visibility history** (a disclosure, in View and Edit; an expanded history is a focusable scroll
  region, and "No visibility changes recorded." when there are none);
- in Edit only, the project actions **New project…**, **Import project…**, **Refresh from
  file…** (active projects) and **Hide from project list…** or **Unhide**. Their modals are
  unchanged and return focus to the switcher trigger. New project and Import project stay
  disabled while editing information is refreshing, as before. In Entra mode,
  New project and Import project are also available in View;
- in Entra mode, each project has an **Owner**, **Editor** or **Viewer** text tag.
  Owners can choose **Share project…** in View or Edit to open a dialog without
  leaving an editor draft. The dialog accepts an email address and role, lists
  active and pending grants and shows access history on demand. Role changes and
  confirmed removals apply immediately. Escape and Done close the dialog once
  saving finishes, and focus returns to the switcher;
- Entra System admins can open **Admin** from Settings. The page lists People
  and Project access, including projects without an Owner. The purge section
  keeps the install-time password check.

↑/↓ (wrapping, as in the app-bar menus) and Home/End move between the listbox, the toggle, history
and actions; Tab moves between the listbox and those items; ↓/↑ on the trigger opens the popup or
moves into its listbox. The popup never extends below the viewport: it scrolls, and the listbox
shortens while the history is expanded. Escape, Tab out or a press outside closes the popup. Project
switching, New project, Import project and Refresh from file are guarded transitions (ADR-075
§4.3) when an editor holds unsaved work.

Do not add production-looking controls for deferred features.

### Workspace address (#765)

The workspace uses `/?project=<project-id>&view=<view>`. Scope and Estimates append
`&item=<item-id>` when an item is selected. The identifiers are stable project and
scope-item IDs. The view values are `scope`, `estimates`, `baselines`, `plan`,
`progress`, `calculators`, `staffing` and `history`. Without a project, the workspace
opens the first visible project in the addressed view when one is available. Without
a recognised view, it opens Scope.

Project and view changes add a history step. Opening the first item also adds a
step, and selecting another item in that project and view replaces the current
step. A copied address opens the same workspace and, when it names an item, opens
the Details pane. Back and Forward preserve automatic project selection so a
hidden automatic choice can still be replaced. Moving between anchors in the
same address leaves the Details pane as it is.

Back and Forward that leave the current workspace state pass through the editor
guard, including when the destination is another app page. In-app departures use the same
guard for changed form controls and registered drafts. Changing filter options or choosing a
Change Set alone does not require confirmation. **Keep editing** keeps the form
and current address. **Discard and continue** resumes the departure. A departure
waiting on a successful save resumes through the guard when the save completes.
A browser-controlled exit that unloads the document uses
the browser's confirmation. If the sign-in session ends, the app clears cached
project data and loads Sign in in a fresh document without offering to keep the
draft. Filters and Edit mode keep their existing session behaviour. A fresh tab
starts in View mode with its default filters.

A project outside the user's access or an unknown project opens **Project was not found**.
An item missing from the addressed project opens **Item no longer available** in
Details. The project in the address determines where the item is looked up.

## Required local profile (D-097 / ADR-044)

View is the default. Entering Edit without a profile opens **Your name** and keeps
View active until a valid profile is saved. A trimmed display name (1–80 characters,
no control/invisible formatting characters) is required. Email (basic format
validation) and initials (up to 8 characters) are optional browser-local fields;
only actor key/name headers accompany writes. The avatar menu says **Editing as <name>**
in Edit, **Local name: <name>** in View, or **Name required to edit** before setup, and the amber
editing bar repeats **Editing as <name>** while Edit is active. **Your name** in the avatar menu
edits the profile later. Clicking **Viewing** to switch to Editing without a profile opens **Your name**
first; its hint says "Name required to edit". Cancel/Escape leaves View active when setup
was required. A changed name receives a new key; earlier history retains its name.
Existing saved browser names remain usable. Storage failure permits the profile for
the current page only; clearing storage requires entering a name again.

HTTP writes reject absent, blank or invalid actors with HTTP 400 and a message to
set **Your name**; there is no server actor fallback. Tour-project creation also
collects a name before writing. Backup download records no actor and remains available
in View without a profile. There is no browser legacy-import workflow in V0.
Names provide local attribution only; no authentication, permissions or account
claims are made. UI, help and tour omit assurance labels; database assurance and
immutable historical records remain unchanged. Email/initials never reach the database.

## About ScopeΣ (D-091)

**About ScopeΣ** in the **Help (?)** menu opens a native modal **About ScopeΣ** dialog
in every workspace view, including Plan, without changing project, view, search,
filters, expansion or selection. Escape or Close dismisses it and restores focus to
the Help button (D-137 moved the launcher from the header into the Help menu). A definition list shows release label (`RELEASE_LABEL`, for example **v0.5.0**), full
and seven-character source revision, commit timestamp, dirty flag, server process
start time, latest applied database migration, and Node.js/Next.js versions.
**Copy details** copies the same labelled values as plain text; unavailable clipboard
access offers selectable text and an explicit message. The dialog fits 1280×720 and
uses the shared light/dark theme colours.

`GET /api/about` reads deploy-time `SOURCE_REVISION`, `SOURCE_DIRTY` and optional
`SOURCE_COMMITTED_AT` (ISO 8601 timestamp with time zone, as produced by git `%cI`).
Absent values are UNRECORDED/UNKNOWN, invalid commit dates are INVALID, and no Git or
filesystem guess supplies missing metadata. The application DB role reads the
applied migration count and newest journal record by id/created_at. The production
runtime has no journal file for reliable tag mapping: it shows count and recorded
`created_at` timestamp (not migration application time). A failed DB read shows
UNAVAILABLE while preserving build fields. The existing Host allowlist applies;
this read-only endpoint adds no permission or authentication behavior.

The status bar ends with one compact line, **‹release› · rev <short>**,
across Scope, Estimates, Plan, Baselines and Calculators (including details pane
Phases/Resources tabs). It uses the same `/api/about` query as the dialog and stays
absent until data arrives; loading never claims UNRECORDED. (D-137 slice 2 moved it
from the separate build footer into the status bar.)

## Report a bug (D-170 / ADR-091)

The app bar shows **Report a bug** (Lucide Bug, tooltip and accessible name "Report a bug")
directly before Help, in Viewing and Editing and every tab. The validated public URL is passed
from the server; an invalid URL hides the button. No local profile or project write is needed.

The native modal uses the Feedback eyebrow, **Report a bug** title, × **Close**, standard width,
and these sections in order:

- "Write your report on GitHub with your own GitHub account. Nothing is sent from ScopeΣ; you need a GitHub account to submit."
- **Added to the issue text:** App version (release and revision, or "not available"), Current view,
  Browser (family and major version), Window size (width × height). The note reads "No project data,
  project codes, work-package content or profile name. You can edit everything on GitHub before you submit."
- **Diagnosis log (optional):** **Download diagnosis log (.txt)**, disabled as **Downloading…**
  while fetching. Its described hint reads "Attach the downloaded .txt file to your GitHub issue if you like. It holds
  the last 30 minutes of this installation: action names, project ids, profile names and error codes;
  no field values." Success announces "Diagnosis log downloaded: N entries." Failure is an alert
  with CircleAlert: "The diagnosis log could not be downloaded. Try again, or open Help ▸ Diagnosis."
- Footer note **Opens GitHub in a new tab.**, **Cancel**, and primary **Open GitHub**, a real anchor
  with ExternalLink, target `_blank`, rel `noopener noreferrer`, accessible name
  "Open GitHub (opens in a new tab)". Initial focus goes to this link. Activation records
  `bug.report_link_opened`, keeps the dialog open, changes Cancel to Close and the note to
  "GitHub opened in a new tab." A persistent screen-reader status announces the same sentence.

Escape, Cancel/Close and × close and restore focus to the header button. No text is typed here.
The link sets only `body`, preserving existing base query parameters. The Markdown template has
**What happened**, **What did you expect**, and **Environment**, with short comment hints.
It contains only the four visible context items and the ScopeΣ footer. At 2,000 URL characters,
context lines are removed in order Window size, Browser, Current view, App version, then hints;
if still too long the base URL is used without a body. The reporter edits and submits on GitHub
with their own account. No server tracker call or token remains.

## Plan view

The read-only Plan view (D-085 / ADR-042) uses the shared workspace frame (D-137 /
ADR-075 §2, slice 13c): no visible title row (sr-only `h1` "Plan"); an info bar in
the message stack, "Recorded phase dates only; dependencies and scheduling are not
calculated."; a slim summary bar **Start · Finish · Length · Scheduled n of m**; then
one card whose toolbar holds **Timeline** and **Refresh plan** above the timeline (the F6 grid stop). The Not scheduled list and the
records table follow as soft cards. The status bar reads "n phases · m not
scheduled". It shows current recorded phase dates as
calendar bars with parent/child indentation and a labelled Today marker. **Timeline** offers
Weeks (Monday ticks labelled by ISO 8601 week-year, `YYYY-KWnn`), Months, Quarters and Years.
The Plan defaults to Weeks through six calendar months and Months for longer spans. The browser
remembers the chosen resolution per project and shares it with Progress (#933).
The displayed range starts and ends on the chosen period boundaries. When today lies outside
that range (#767), **Today · ‹date›** is pinned to the nearer edge with an outward arrow
and accessible text identifying the edge. The summary adds a **Today** tile with the number of
days until the start or since the finish whenever today falls outside the recorded dates. Parent bars use square heavy brackets, bold text and a "Parent phase"
label, so they read without colour. Each parent retains its own recorded dates.
The summary shows the earliest start, latest finish and inclusive calendar length
among phases with both dates, plus the scheduled phase count; the status bar adds the
not-scheduled count.
Missing dates are named in a Not scheduled list; no dates are inferred.
**Next step (#767).** "No scheduled phases" and the Not scheduled list offer **Set phase dates** (one button; the list
adds none while nothing is scheduled). It switches to Scope and Editing (asking for the name first when needed) and opens
the phase list in the details pane; without a chosen Change Set the chooser opens first. Closing the list returns
focus to **Phases** in Scope. An existing Edit choice resumes without a second mode-change log entry. Viewers and
archived projects see no button.

An accessible records table discloses start, finish, inclusive calendar days,
phase duration in working days (Mon–Fri, inclusive, or "—" when a date is missing; D-207) and calendar name.
Full dates remain on bars and in the records table. The chart and table scroll
within the workspace at desktop and compact-laptop widths, in light and dark
themes. Plan renders no details pane (its open state is kept for the return) and pauses Edit mode; the Edit switch is
disabled there. Returning to Scope or Estimates restores the same Edit
session and selected Change Set (D-100), unless the project changed or profile disappeared. Phases remain editable through
**Phases** in the Scope or Estimates toolbar (the phase list in the details pane); Plan stays read-only.
The view shows recorded dates only: dependencies, scheduling, calendar
interpretation and resource utilization are not calculated.

## Progress view (D-200 / ADR-104, #792; redesigned by D-218 / ADR-115, #1020)

The read-only **Progress** tab follows Plan and uses the shared workspace frame: sr-only `h1` "Progress"; the status bar
reads "baseline · n phases · m not scheduled · status date d". An info bar appears only when the baseline includes
phases removed later. The tab renders the route response of the contract below and computes no figure itself.

- **Status date.** Every project is judged at the **Friday of the previous week** (weeks run Monday–Sunday), taken
  from the viewer's local date, because hours are reported one week behind. The status date counts as a whole day.
  "Behind", "planned by" and the Timeline tile use it; hours spent and completion are the current recorded values.
- **Effective completion (D-221 / ADR-117, #1041).** A work package's completion is the value entered on it; where
  none is entered, it is calculated as hours spent ÷ its planned hours in the chosen baseline, capped at 100 %, and
  blank without planned hours or hours spent. Rows, phases, tiles, the missing counts and the Completed trend line all
  use it. A Complete figure that includes a calculated completion carries the word **calc.** (caption size, muted)
  with a tooltip and hidden text "Calculated from hours spent ÷ planned hours for N work packages; entered for M"; the
  Complete tile's detail ends with "· calc. from hours spent" or "· partly calc. from hours spent". Nothing calculated
  is stored; Scope and the item editor show only entered values.
- **Toolbar card:** **Baseline** select (name, version label and creation date; the latest is marked and chosen by
  default; the choice survives switching tabs), a page-wide **Show** filter (**All work · Effort based · Fixed price**
  with work package counts, plus **Not set** while such packages exist), the status date ("Status date 20 Nov 2026 ·
  end of last week") and **Refresh progress**. The filter restricts the tiles, the plan and the trend; the list of
  work packages without planned hours is not filtered. A filter whose count drops to zero falls back to All work.
- **Notes:** one warning note when figures are incomplete ("Figures are incomplete: completion missing for N work
  packages, hours missing for M. Only work that should have started is counted. Rows with a gap say “partial”.").
  Only work packages with planned hours in a dated phase that started on or before the status date count as
  missing. When nothing is recorded anywhere, an inline note says "Nothing recorded yet." and where to enter the
  values instead; the plan still shows.
- **Headline tiles** (`dl` "Progress summary"): **Complete** (% and "planned by 20 Nov: n%", flag "Behind plan" or
  "On plan", judged on the whole percentages as shown; when phases without dates hold planned hours, the detail gives
  the shares of the dated planned hours, "dated work: x% done, y% planned by 20 Nov", and the flag reads "Behind plan in
  dated work" or "On plan in dated work"; when the selection has no hours in dated phases, the % stays and the flag is
  a neutral "No dated planned hours" with an icon), **Hours spent** (hours and "of N h planned", flag "N h over for the completed work" or "Within plan for
  the completed work"), **Forecast at finish** (hours and "+N h vs. plan (+n%)"; hours spent + remaining effort over the
  current work packages, also those added after the baseline, equal to the Billing packages total, D-222 / ADR-118; never shown as fine while entries are missing) and **Timeline** (elapsed % and "Day x of y · finish
  date"). Flags carry an icon and words.
- **Plan view (Gantt):** a collapsible table in the style of MS Project with columns Phase / scope item, Planned h,
  Spent h, Complete and Status and a time lane. Rows are phase → level 1 → level 2 → level 3 of the chosen
  baseline's hierarchy, never deeper; deeper work packages roll up into their level 3 ancestor, so the rows of one
  level add up to their parent and the phase; displayed tenths are reconciled so they also add up as shown. Phases show their name only; scope rows show code and title. Each bar
  spans the phase dates and is filled to the row's Complete %; "Not scheduled" replaces the bar of an undated phase.
  A dashed status-date line labelled "Status 20 Nov" crosses all rows and is pinned to the nearer edge with its date
  when outside the plan. Statuses, each with icon and words: No planned hours, Not scheduled, Finished, Not started,
  No completion yet, Behind, On track. Behind and On track appear on phase and level 1 rows only; a level 2 or 3 row
  that would get one shows "–" with hidden text "No verdict at this level" (D-221 / ADR-117). "· partial" marks rows with gaps and a warning mark flags spent hours above the
  completed work. Each row with children has an expand button (Enter or Space; Arrow Right opens, Arrow Left
  closes); **Expand to** opens all rows to Phases, Level 1, Level 2 or Level 3. **Timeline** (Weeks or Months) is
  shared with Plan; until a choice is saved, Progress uses the baseline's span to choose. Rows are virtualised so
  about 1 000 work packages stay responsive. The left block is 640 px (720 px from a 1 500 px window, 480 px below 1 150 px, where the Planned h
  column is hidden) with a 12 px indent per level; the Complete column is 96 px (92 px below 1 150 px) to fit "100% calc.". Period lines sit under the bars; only the status-date line
  crosses them.
- **Trend view:** cumulative **Planned** (dashed, neutral), **Spent** (solid accent, round marker) and **Completed**
  (planned h × effective completion on each date, solid violet, square marker) lines with direct end labels and the status-date line; the
  chart's accessible name summarises the end values, and **Show as table** discloses every point.
- **Hours by week view (D-219 / ADR-116, #1021):** the third view (**Plan · Hours by week · Trend**). Toolbar:
  **From week** and **to** selects (ISO week and Monday date, up to 104 weeks back from last week), **Last week**,
  **Last 4 weeks** (the default range), **Scope level** 2 or 3, **Copy for workbook** and **Export hours (.csv)**. With no
  recorded week (#1065), a single note explains how to record the first week or where to turn on **Weekly hours import**.
  The date controls and scope level are disabled, as are week-based export and copy. Editors can import or close the first
  week from the empty view when weekly hours are on. Three sums above the table
  split the period by the current contract type: "Effort based · to invoice", "Fixed price · not invoiced by hours" and
  "Contract type not set" (with "N work packages: set the type in Scope" and a warning icon). The table rows are a
  total, then one row per Department/Expertise (sorted by name, "No Department/Expertise" last) with an expand button
  (Arrow Right opens, Arrow Left closes), then the level 2 or 3 scope items under it; deeper work packages roll up.
  Columns: Department/Expertise · scope item and In period h (sticky), then one per week with the ISO label and a caption: the Monday date, "opening" for the
  first imported week (everything recorded up to it) or "no import" ("–" in the cells; those hours land in the next
  imported week). A week's hours are the recorded actual effort at its latest import minus the previous imported
  week's. A figure that includes a correction (any work package's total lower than at the import before) carries "*",
  hidden text "(includes a correction)" and the footnote "* Includes a correction: a work package's total was lower than at
  the import before." The opening footnote adds that the opening balance is included in In period and in the sums. Hours use two decimals. Footnotes explain
  corrections, missing weeks, the opening balance and hours recorded since the latest import. The page's **Show**
  filter applies (current contract type); retired items keep their hours; the view ignores the chosen baseline.
  **Copy for workbook** (D-226 / ADR-120, #1044) opens a menu with **Copy time-sheet rows** and
  **Copy remaining effort** in View or Edit mode. Time-sheet rows fill A–L for imported weeks at the chosen scope
  level and contract filter. Column D (Leistungsdatum) is the week's Monday in `DD.MM.YYYY` (for example,
  `02.11.2026`). The opening balance is omitted. Remaining effort uses the current billing-package totals
  for the contract filter, independent of weeks. A missing billing-package assignment opens an item list with
  **Open in Scope** actions. Success appears after the CSV button for eight seconds or until the next copy or selection
  change. When automatic copying fails, a dialog opens with the copy text selected.
- **Billing packages view (D-222 / ADR-118, #1043):** the fourth view (**Plan · Hours by week · Trend · Billing
  packages**). One table of the current work: ID, Name, Modul, Planned h, Spent h and Remaining h per billing package
  (active packages, and retired ones while work is still assigned, marked "· Retired"), then an **Unassigned work**
  row with its work package count and a **Total** row; package rows and Unassigned work add up to the total. Each work
  package counts once, under its effective billing package: its own, else the nearest assigned group above it.
  Planned h is the expected effort of the current active estimate (0 without), Spent h the recorded actual effort,
  Remaining h planned − spent, or planned × (100% − Complete) when completion is recorded, never below 0; retired
  work has none. Hours are exact decimals, not rounded. A collapsed list below names the work packages without a
  billing package. The page's **Show** filter applies; the view ignores the chosen baseline.
- **Weekly import blocking:** with **Project setup › Weekly hours** on and last week not imported, a warning note on the
  page reads "Hours for week N (Mon – Fri) are not imported yet (due Tuesday d)". A range that includes last week shows
  the blocked panel (lock icon, "Week N (…) is not imported yet", **Import hours for week N** for editors, which
  switches to Scope Edit mode and opens the Jira import, otherwise "Ask an editor…", and **Show earlier weeks**); the
  export button is `aria-disabled` with the reason as its description. Without imports an empty state explains the
  Tuesday routine. With the setting off nothing is blocked.
- **Close a week by hand (D-223, #1042):** for editors, the warning note and the blocked panel also offer **Close week N
  with the hours entered by hand** next to **Import hours for week N**; viewers see "Ask an editor of this project to
  import the Jira file or close the week." It switches to Scope Edit mode as the import does and opens
  the dialog **Close a week by hand**: a **Close week** select with the weeks the import allows (not earlier than the
  latest recorded week, not later than last week; last week first), a status line ("This is the first recorded week:
  it sets the opening balance…", "The hours of week N will be the totals as they stand now minus those at week M." or
  "This replaces the earlier import of week N; the latest import of a week counts."), the hours entered since the latest
  recorded week, and the main action **Close week N**. It writes the same weekly snapshot as the import
  (`weeklyHours.closeWeek` editing command) in its own closed Change Set ("Week N closed by hand"), and returns 409
  without writing when another week was recorded after the dialog opened; History lists it as "Week closed with hours entered by hand" with
  "Closes week 2026-W49 with the hours entered by hand, no Jira file", and an imported week as "Covers week 2026-W49
  (Jira import)". With the setting off the action is not offered and the server refuses it.
- **Bottom of the page (collapsed):** "N work packages without planned hours in this baseline (X h spent, not in the
  figures above)" lists work packages with hours spent or completion and one of five reasons: "Added after this
  baseline", "Retired before this baseline", "Was a group in this baseline", "No estimate in this baseline" or
  "No hours allocated to phases in this baseline". Work packages retired before the baseline appear only if hours or
  completion were recorded; a recorded zero counts. **How these figures are calculated** explains the sources, the
  status date, the calculated completion and the verdict rows, the split across phases, the forecast formula (hours
  spent + remaining effort) and the remaining-effort rule, how billing packages add up, and that recorded values never
  change estimates.
- **States:** loading and error panels as in Plan (an unknown baseline offers "Show the latest baseline"); without a
  baseline the empty state "No baseline yet" names the next step and **Go to Baselines** opens the Baselines tab.
- Read-only in View and Edit mode: like Plan it pauses Edit mode and writes nothing. Hours use the one-decimal format
  of Scope and Estimates; percentages are rounded to whole numbers for display, with the exact value in the tooltip.
  Scope, Estimates, the details pane, Baselines, Delta, the CSV and the customer report still show no
  planned-versus-actual comparison.
- Below 760 px window width the workspace tabs (eight with Staffing) tighten and the tab strip scrolls sideways (was 640 px).

## Staffing view (#929, #949, #950, #955)

The **Staffing** tab sits between Calculators and History and is read-only.
It shows expected effort and FTE by Department/Expertise and phase. The phase
names head the columns, their codes appear on hover, and **Working days** has
its own numeric row. The matrix and the **Machine timeline** share phase
colours. The timeline shows one band per machine (from phase names such as
`M1 - Assembly`; other phases share a band), with phases as labelled bars
stacked in lanes so overlaps are visible, flagged finish milestones as diamonds
with label and date, and a year/month axis. Reversed or invalid dates do not
affect the axis or draw a milestone. Phases without dates are counted in their
band and listed in the “Timeline dates as a table” disclosure. The timeline
can scroll when its available width is limited, including with cell details open.

The Hours view rounds to whole hours and shows `<1` for non-zero values that
round to zero. Totals use exact hours before rounding. Both measures announce
exact hours on cell buttons. Zero-hour phases are hidden from the matrix unless
selected. Only the FTE view shows Peak FTE.

**Export to Excel** downloads three sheets. **Staffing** keeps the matrix with
name-only phase headings, a numeric **Working days** row, and hidden phase
codes. Edit the phase hours or the named productive hours per day input on
**Staffing** to recalculate FTE and totals. **Data** has one filterable table
row per department and phase, with linked hours and rate, working days, live
FTE and a total of the hours. Formula results are saved with the workbook.
FTE without applicable working days shows “—”. Unallocated hours have their
own rows so pivot totals match Staffing. An empty Data sheet shows the column
headings. **Timeline** shows the phase names and month cells in the app’s
light-theme phase colours and prints on A3 landscape, one page wide.

## Project history (D-199 / ADR-066 decision 1, #760)

The seventh workspace tab, **History**, after Staffing, is a read-only timeline of the open project. It uses the Plan
frame (D-137 / ADR-075 §2): sr-only `h1` "Project history"; an info note in the message stack, "Read-only record of
saved changes, newest first. Times are shown in your time zone."; then one card holding the filter toolbar (the F6
toolbar stop) and the timeline list (the F6 grid stop). No summary bar and no details pane; Edit mode pauses and the
mode menu shows "History is read-only", as in Plan and Staffing. The status bar reads "n entries shown" and adds
"older entries available" while more pages exist.

- **Filters** (native labelled controls, wrapping like the grid toolbar): **Person** (Everyone or a person with
  recorded changes), **From** and **To** (local calendar days, To inclusive), **Kind** (All kinds, Items, Estimates,
  Phases, Vocabulary, Project setup/import/copy/refresh, Baselines and, in signed-in mode only, Sharing). **Clear
  filters** appears while a filter is set. **Refresh project history** is an icon button (`aria-disabled` while
  refreshing). Filters are kept per project when switching tabs. A start date after the end date shows "Check the
  dates" without a request.
- **Entries** form an ordered list named "Project history, newest first". Each entry starts with its kind as a word in
  a neutral outlined tag (**Change Set**, **Baseline**, **Sharing**), so colour never carries the kind, then a bold
  title and the local date and time on the right (under the title below 900px):
  - Change Set: "<code or No code> · <reason>", the summary ("3 items revised, 1 estimate created"), then person ·
    "also" other people with events in the set · source · Open or Closed · "Last change <time>" when a later edit
    reused the set. The title is a disclosure button (`aria-expanded`, chevron) described by the summary.
  - Baseline: "Baseline created: <name>", "<version label or Unlabelled> · Saved state n", person.
  - Sharing: "<Access granted | Role changed | Invitation accepted | Access recorded at sign-in setup | Access removed |
    Invitation replaced>: <name or pending invitation>", the role and the person who made the change.
- **Expanded Change Set:** internal reason, customer explanation (when set) and the number of recorded changes, then a
  detail table (caption "Changes in Change Set …, in recorded order"; keyboard-scrollable region below 760px) with
  columns Change (plain-language event label; an unknown type shows its stored name), Item or entry (code and title
  with "as of this change", "current name" or "as recorded" below), Details ("Changed: Title, Sort order", rename
  "old → new", retirement reason, copy counts), Person (only when it differs from the set's creator), Time with
  "Sequence #n", and **Item history** for events about a scope item or its estimate. Up to 200 events load at a time;
  **Show more changes** loads the rest. Phase revisions show old → new values from the saved revisions with
  the phase editor’s labels. Phase duration uses working days derived from the saved dates. For older
  entries without the matching revisions, show the recorded changed field names.
- **Item history** switches to Scope, selects the item, opens the details pane on its **History** tab and moves focus
  to that tab (the existing item history; no second history logic).
- **Paging:** 50 entries per page; **Show older changes** loads the next keyset page and moves focus to the first new
  entry; "Start of the project history" ends the list. A persistent `sr-only` status announces loading and refreshing.
- **States:** loading ("Loading project history…"), error with Retry, empty ("No changes recorded yet" or, with
  filters, "No changes match these filters" with **Clear filters**), and an inline alert if an older page fails.
- Checked at 1440×900 light and 1280×720 dark (browser test) and around 860px; long names and reasons wrap.

## Calculators view

The fifth workspace tab, **Calculators**, after Plan, began as the read-only V0 catalogue (D-145 / ADR-079;
[approved design](planning/F010_CALCULATOR_CATALOGUE.md)). The sr-only `h1` and message stack note
"View only. Choose Editing to author a calculator; published versions never change."
precede summary tiles **Versions · Offered for new estimates · Not offered · Lookup tables**.
Two Plan-style cards show Calculator versions and the selected Version details in a 5:7 split (even split below 1500 px, where the Published column is hidden and the date stays in Version details),
stacking below 1100 px. On narrow windows, keyboard focus reveals each of the five workspace tabs within the scrolling strip. Tables scroll in labelled keyboard-accessible regions; the versions
list is the F6 grid stop. The status bar shows calculator/lookup version counts and the existing build revision.

The list includes Published, Retired and Draft versions, ordered by family name then newest version first.
It shows whether a version is offered for new estimates, current project usage and publication date.
Admission is shared with the editor, including the Legacy PSP two-lookup condition. Usage counts only current
active estimates on this project's non-retired work packages. Selection is separate from Scope selection,
kept per project while switching tabs, and initially uses the first offered version (otherwise the first version).
Refresh keeps focus while fetching and ignores repeated activation.

Details show publication state, author/time, usage, inputs from the stored
JSON schema (plain labels/types, required flags and stored constraints), output components, phase allocation
policies, rounding and expandable lookup entries. Components have no stored formula/policy of their own;
the Allocation rule column shows the matching allocation policy, otherwise "None". The stored decimal-string patterns of the built-in schemas read as "Decimal number" with "≥ 0, up to n digits before and m after the decimal point"; any other pattern is shown verbatim. Unknown input
schema shapes say "See stored definition". The collapsed **Stored definition (JSON)** disclosure preserves
version identity and all three stored manifests; configured versions also include their complete definition and worked examples. A separate Lookup tables section includes every lookup version
and its entries in stored sort order. No definition-level lookup relation exists in the schema: dependencies
come from known maintained implementation references and stored estimate pins, with their basis stated in the view.
Unrecognised unused versions explicitly say no lookup dependencies are declared or recorded.

Post-V0 D-166 / [ADR-088](adr/ADR-088-installation-wide-configured-calculators.md) adds authoring in named
Edit mode. The calculator catalogue renders no docked pane while
retaining its open state. In View the catalogue remains inspect-only. Edit adds Create calculator, Start PLC
calculator, Edit draft (configured drafts) and New version (configured publications). It does not add retirement,
comparison or global shortcuts. Publication is installation-wide; the selected project provides usage context,
not ownership or authorization. No project Change Set is required for authoring.

The existing modal/Field/EditSection controls edit the bounded components, reference person-hours, declared
units and quantity bounds/defaults, factor options/applicability and independently expected examples. There
is no JSON/code/formula editing. The PLC starter labels its assumptions provisional. Save draft, Validate and
Publish are distinct; unsaved changes must be saved before validation/publication. Show draft revision,
last attributed action and validation results. Publication is explicit and immutable, revalidates the saved
revision and cannot silently update estimates. A copied publication starts a new version draft.

Authoring shares the workspace dirty/busy/unknown-outcome/profile-change guard. A changed profile retains dirty
work read-only. A lost response permits retrying the same request with its captured actor; Reload/check settles
that same request before accepting new work. The modal's existing scroll body and persistent footer keep
controls reachable at desktop and compact-laptop widths. Configured estimate inputs show component inclusion,
quantity/unit/bounds, simple factor selects and one contingency percentage. Preview shows component person-hours,
expected effort, contingency, commercial zero and quoted total separately. Explicitly switching to/from a
configured version resets proposed inputs/allocations; stored history remains pinned.

`GET /api/projects/{projectId}/calculators` retains its repeatable-read read-only snapshot; missing projects
return 404. `GET /api/calculators/{calculatorId}` inspects a configured version; `POST /api/calculators` accepts
bounded, explicitly attributed create/save/validate/publish commands. See ADR-088 for transaction/schema and
publication validation details. Configured project transfer is refused explicitly; backups preserve definitions.

## Scope

Default operational columns:

```text
PSP/WBS code
Title
Department/Expertise
Machine/project dimension summary
Resource requirements
Estimate indicator
Expected effort total
Quoted effort total
Phase summary
Status
Tags
Validation indicator
```

The exact column set is finalized from real Excel screenshots and user feedback.

Behavior:

- hierarchy expansion/collapse;
- fixed code/title columns;
- virtualized rows;
- search;
- multi-select filters by estimate, validation, discipline, machine, resource type, phase, feature marker and status (see "Filters" above);
- a click on a row (work package or group), Enter on a row or a calculation cell opens it in the
  docked details pane; arrow keys only move focus;
- Keyboard (#123): rows first, then cells. The body has one roving Tab stop; in-row
  controls have `tabindex=-1`. Tab/Shift+Tab leave; Tab/F6 restore the last row or cell, found
  by its item id even when filtering or a profile switch moved it. The cursor row stays mounted
  during virtual scrolling: wheel scrolling preserves DOM focus without scrolling back. The cursor stores the column id;
  if a Scope/Estimates or review-profile change removes that column, re-entry uses the same row
  in row mode. If the row itself is gone (for example, after filtering or collapse), use the first row.
  Pointer focus on any row descendant (including a cell or button, also after a drag) always
  returns to row mode. Keyboard targets stay below the sticky heading and unpinned cells are
  revealed beside the pinned columns.
- In row mode, ↑/↓ and Home/End move between rows. ← collapses an expanded group,
  otherwise moves to its parent. → expands a collapsed group, otherwise enters its first cell.
- In cell mode, ←/→ move between cells; ← on the first cell or Escape returns to the row.
  ↑/↓ keep the column; Home/End move to the first/last cell. Ctrl+Home/End reach the
  first/last row in either mode; PageUp/Down move by fully visible rows, keeping the column.
- Movement never selects. Enter opens details and focuses its tab; in an Estimates review
  cell it opens Calculation, and in a truncated value cell it opens the full-value dialog,
  which restores focus to the cell. Space selects and opens details with focus staying in the grid.
  Header filter, help and resizer stops are unchanged.
- View mode prevents accidental editing;
- calculated totals are read-only;
- Expected (h) and adjacent Quoted (h) sum the same matching leaf estimates using
  Decimal arithmetic; groups carry the same partial (warning) mark for missing estimates,
  and unestimated work packages show a muted dash ("No estimate") in both columns;
- compact text cells provide the complete value in a native tooltip and a labelled
  button (with a visible ellipsis affordance). Click or Enter on its gridcell opens a wrapping,
  selectable full-value dialog; Escape/Close restores focus. This leaves row selection,
  row keyboard navigation and virtualized row heights intact. The full-value dialog stays a modal
  (ADR-075 D2). Titles and Estimates values open the item in the details pane.

V0 does not require bulk editing.

## Estimate indicators

V0 displays:

| Type | Meaning | Visual treatment |
|---|---|---|
| Direct | Stored estimate on a work package | Blue label/icon/subtle accent |
| Rolled up | Computed sum on a group | Neutral grey `Σ` label ("Rolled-up") |
| None | Work package without a stored estimate | Muted text "None", no icon |

Red and green are reserved for errors/status. Do not show Control or Allocation Envelope as selectable types in V0.

## Details pane (item details)

D-137 / ADR-075 §3 and §5, delivered in slice 7 (2026-11-06). It replaces the modal item drawer
(D-026 amended). Slice 8 hosts the Change Set chooser and the item editor in the pane (see "Change Set
chooser and item editor in the pane"), slice 9 the estimate editor ("Estimate editor in the pane") and
slice 10 the phase list, the phase editor and the retirement review ("Phases and retirement in the
pane"); Project setup still opens as a modal from the toolbar. The editor guard (slice 6) applies to
every pane path.

- **Region.** A labelled non-modal region "Details" right of the grid column, full height from below
  the tabs to the status bar, beside the message stack and content. It never traps focus. It is not
  rendered on Plan or Calculators. On Baselines it shows only Baseline details or Contributions, on request (see
  "Baselines"); its open state is kept for the return and never changed there.
- **Header and footer.** A fixed bar ("Details", × **Close details**; "Back to grid" in the
  full-width view) and a fixed D-135 footer: **Close**, then in Edit **Edit item** · **Edit estimate**
  / **Create estimate** (work packages only) · **Retire item**, 9px gaps. One body scrolls between
  them: item header (kind, outline code, title, path, expected hours),
  then the six tabs, sticky at the top of the body, then the tab panel.
- **Tabs.** Overview · Calculation · Phases · Tags & Dimensions · Resources · History, with roving
  tab focus (Arrow keys, Home, End). Overview's effort section lists Expected effort, Contingency,
  Commercial buffer and Quoted effort separately with exact precision (invariant 17); no difference
  is labelled "buffer". A newly shown item starts on Overview (Calculation for an estimated item in
  Estimates); a calculation cell opens Calculation. The chosen tab survives snapshot refreshes and
  saves of the same item.
- **States.** Open without selection: "No item selected" with how to select. Loading: "Loading item
  details…" in the panel (`aria-busy`). Error: message and **Retry item details**, with Close in the
  footer. Unavailable: "Item no longer available" when another save removed or retired the selected
  item, with Close (which clears the stale selection); right after this browser's own save, while the
  snapshot is still behind the saved sequence, a just-created item shows the loading state instead. A
  selected row hidden by search, filters or
  the calculator profile stays shown with the note "Hidden by current filters". Filters and search
  never close the pane.
- **Opening and closing.** A click anywhere on a row (work package or group; controls inside the row
  keep their own action), Enter on a row, keyboard activation of a title, or a calculation cell opens
  the pane; arrow keys only move focus. Close with ×, the footer Close, the **Details** toggle, or
  Escape while focus is inside the pane (field help, menus and the tour take Escape first; there is
  no page-wide Escape handler). Opening with the pointer keeps focus in the grid; keyboard opening
  moves focus to the active tab. Closing returns focus to the selected row, then the Details toggle,
  then Search; focus that stays on a control (the toggle) is not moved. After a save the pane stays
  on the saved item; a new item is selected; a retirement selects the nearest surviving ancestor
  (none for a top-level item). Retained editors return focus to their pane footer action, except after a
  retirement, whose launcher is gone: focus then moves to the surviving ancestor's row (or the pane
  footer when the row is not rendered), and after a top-level retirement to the Details toggle, then
  Search. Each open request applies its tab and focus once; reopening the pane (Details toggle, Plan →
  Scope, switching back to a project) never moves focus or restores a stale tab.
- **F6.** F6 / Shift+F6 cycle app bar → tabs → message stack (only while it shows content) →
  toolbar → grid → pane → status bar, landing on the grid's roving row or cell and the pane's active tab. F6
  does nothing while a modal dialog is open.
- **Splitter.** "Resize details pane", `role="separator"` with `aria-valuenow/min/max`, its own Tab
  stop (not in the column-resizer group). Left widens the pane by 16 px and Right narrows it
  (Shift: 64 px); Home/End jump to the minimum/maximum; Enter or double-click restore the saved
  preferred width (or the default when none was saved), clamped, without writing storage. Pointer
  drags use pointer capture and update at most once per animation frame; a drag that moved writes
  once on release, a plain click writes nothing.
- **Pane width buttons (#124).** Before Close, 26×26 Narrow details pane (ChevronsRight)
  and Widen details pane (ChevronsLeft) change the activity width by 64 px through the
  splitter's resize function and persistence. At a bound they remain focusable with
  `aria-disabled` and a title and description: Minimum width for this activity / Maximum
  width. Both hide with the splitter in full-width view. Tab reaches them before Close;
  F6 regions and the splitter's restore action stay unchanged.
- **Widths (content audit 2026-11-06, slice 7 record).** Viewing: default 560 px, minimum 400 px.
  The grid keeps at least 520 px; with the column's 24 px + 16 px gutters and the 8 px splitter the
  pane maximum is the window width − 568 px (872 px at 1440, 712 px at 1280). Below 520 px of pane
  width the detail lists narrow their label column and the tabs tighten (and wrap as a last resort),
  so all six tabs stay visible at 400 px; saved technical values wrap inside history cells. Estimate
  (760 px = 720 + padding, slice 9) and wide (920 px, minimum 640 px; the Change Set chooser and the
  item editor from slice 8) are separate activities with their own saved widths.
  Beside the pane the grid column reflows by container width: the toolbar wraps (and at any width
  when its controls do not fit on one row, never squeezing a control below its minimum or 24 px; #147) and
  the summary scrolls sideways. Saved column widths (D-092) are never changed by the pane. Outline
  and title stay pinned while they leave at least 160 px of the grid to scroll through; with enlarged
  saved widths beside the pane only Outline stays pinned (or nothing), so every column stays reachable.
- **Persistence.** `localStorage` key `scopesigma.detailsPane.layout.v1` `{viewWidth,
  estimateWidth, wideWidth, open}`. `open` defaults to true and is written only by the Details toggle
  and ×; opening from a row, Escape, the footer Close and Back to grid do not write it. A width is
  written only by a deliberate resize; widths are clamped when applied and never persisted clamped.
  Unavailable or corrupt storage falls back to the defaults without an error. An item in the
  [workspace address](#workspace-address-765) opens its pane without writing the saved open preference.
- **Full-width view.** When even the 400 px minimum does not fit beside the grid minimum (windows
  narrower than 968 px), an explicitly opened pane replaces the grid as an in-layout view below the
  message stack, with **Back to grid** (guarded; hides the view for the session without writing
  storage). Below that width, an address with an item opens the full-width pane. A saved open
  preference alone keeps the grid visible and the toggle unpressed. When the full-width view hides the control that
  had focus (the Details toggle, or the grid after a resize), focus moves to the active pane tab, or to
  Back to grid without a selection. This is a rescue, not a pull: focus left on the page itself after a click
  on blank space stays there (R2 review 2026-11-06). Editing notices (loading, Retry editing, "no longer active") stay
  visible above the full-width view, so a footer action is never silently ignored.
- **Splitter grip.** A persistent grip in `--splitter-grip` (≥3:1 against the workspace and the pane in
  both themes) marks the splitter at rest; hover, drag and focus add the full-height line and the focus
  ring.
- **FTE demand breakdown.** The summary's FTE demand panel opens in the top layer (Popover API), so the
  summary bar, which scrolls sideways beside the pane, never clips it; it stays in Tab order after its
  summary.

The pane does not navigate away from the grid.

### Overview

- code and title;
- stable identity in an advanced section;
- hierarchy path;
- description;
- discipline/status;
- dimensions/tags;
- current Change Set and validation.

### Calculation

Readable calculation trace:

```text
Input/lookup values
Component rows
Expected total
Contingency
Commercial buffer
Quoted effort
Rounding and warnings
Model and lookup versions
Overrides
```

### Phases

- component-to-phase allocation table;
- basis and resolved hours;
- explicit unallocated amount;
- pinned phase version details.

### Resources

- controlled resource-type assignments such as `PLC`, `SW`, and `Admin`;
- several resource chips per work package;
- qualitative display such as `PLC · SW` when no numeric demand is known;
- phase-scoped display such as `PLC 20% · Admin 10%` without requiring the displayed
  percentages to sum to 100%;
- support for quantities above one FTE, such as `Service 200%` for two full-time people;
- FTE totals by resource type and phase;
- derived resource-demand hours only when the phase working duration is authoritative;
- clear wording that percentages are assignment units/FTE demand over the selected
  phase, not shares of expected effort;
- qualitative assignments are visibly excluded from numeric FTE totals.

### History / Change Context

- revisions;
- changed fields;
- actor/assurance;
- Change Set reason;
- baseline membership;
- source import.

Each change entry has a visible border and alternating semantic surface colours in
both themes. It starts expanded, with a one-line disclosure summary showing the
localized timestamp, revision kind/number and changed fields (or creation).
Expand all / Collapse all affect whole entries; the existing newest-only field
comparison, lazy older comparisons and carried-forward disclosures keep their state.
Bounded-history and INCOMPLETE notices remain explicit.

### D-092 exact displays and column widths

Detailed hours, including details-pane effort/components/allocations,
resource demand, baseline inspection, signed deltas, FTE demand tables and editor
previews, use Decimal to remove insignificant trailing zeros without rounding away
stored precision: `48.000000` → `48`, `12.500000` → `12.5`. Existing thousands
grouping is retained. Phase durations display working hours with up to eight decimal
places, which preserve the stored duration on conversion back to minutes. Scope
grid numbers and the summary bar retain their compact one-decimal rounding,
including `.0`. The delta Markdown report retains six places;
stored values and calculation behavior do not change.

Scope and Estimates column headers have a right-edge resize separator.
Without a rendered grid, the Columns trigger stays visible and focusable with
`aria-disabled="true"`, title and accessible description "No columns to show or size". Activation
does nothing. Losing the grid clears the open request and closes the dialog, including
when a refetch removes rows; returning rows never reopen it. Focus returns to the explicit
trigger, falling back to the row, Details toggle and Search if it is gone.

The Columns icon button (Columns3) in both grid toolbars opens a native modal
"Columns · Scope" / "Columns · Estimates", with backup-dialog sizing and a
scrolling body. A Shown checkbox controls optional columns; required columns say Always shown. Hidden columns keep their width and their sizing actions say Column hidden. Reset all widths leaves visibility unchanged. Each column has a row header, current width text, Narrower/Wider
buttons (16 px steps) and Fit (the separator's fit function). Controls are at least 24×24.
At 56/800 px the bound action stays focusable with aria-disabled, a Minimum width / Maximum
width title and description. Reset all widths restores defaults. Changes apply immediately,
use the existing storage keys and announce the new width politely. Close and Escape return
focus to the trigger. Existing keys and the 56 px minimum are unchanged (#124).

Mouse/touch drag updates widths live. All separators share one Tab stop;
Ctrl+Left/Right moves between them. A focused separator supports Left/Right in
16px steps (Shift: 64px), Home/End for 56px/800px bounds, and Enter to fit content.
Double-click also fits the widest currently rendered row/header content, including
hierarchy indent and cell padding, clamped to those bounds. Virtualized rows and
headers share live sizes; the sticky title follows the resized Outline column.

Widths persist per browser in separate versioned Scope and Estimates
localStorage keys. Only known finite numeric widths load, clamped to bounds, before
the grid's first paint (the grid renders only from client data), so restored scroll
positions use the saved widths. Saving merges, so widths of review columns absent
from the current project are kept. Hidden review columns retain their widths when switching display modes;
unavailable storage leaves resizing usable for the current page.

Cells have no persistent `⋯` marks. Only text that actually overflows offers the
full-value dialog; ResizeObserver recomputes overflow when a column changes width.
Untruncated text is plain text. Truncated buttons start their accessible names with
the visible text and remain outside the Tab sequence (`tabIndex=-1`); row Enter and
item inspection remain available. The dialog preserves row height and selection.
Text uses the available inner width, reserving only normal padding and any partial
total marker.

## Change Set chooser and item editor in the pane

D-137 / ADR-075 §3.5, §3.10, §4 and §5, delivered in slice 8 (release R2). They are activities of the
docked details pane: labelled regions inside "Details", named by their title, with a non-scrolling
header (eyebrow and title) and D-135 footer and one scrolling body. The pane's bar (× **Close details**,
or **Back to grid** in the full-width view) stays above them.

- **Amber bar.** **Editing as <name> · Change Set <code> · Change**. Before a choice it shows
  **Reason for change: none chosen yet** and **Choose reason**. The code (or the reason when a Change
  Set has no code) truncates before the bar wraps. Its internal reason is the tooltip.
  At 1280×720 the bar is one row. **Change**/**Choose reason** is a
  guarded path (ADR-075 §4.3) and is disabled while editing information refreshes. The former bar select,
  its **New Change Set** button and the hint "Choose a Change Set to add or change items." are removed.
- **Change Set chooser** ("Choose a Change Set"). It lists the project's Change Sets that accept manual
  edits, newest first, as radio buttons named by their code and described by their reason and internal
  reason. The current choice stays selected while available. The sole open option is preselected
  when there is no available choice and the chooser is settled. The chooser suppresses that suggestion
  during the refresh after choosing or creating a Change Set and after a choice is lost. Both the chooser
  and **New Change Set** show the same editor note. "A Change Set records why related edits were made
  and stays selected for later edits in this project." The chooser also offers **New Change Set**. The footer offers
  **Cancel** and **Use Change Set** from the bar or **Use and continue** from an edit action. It shows
  "Choose a reason first" when no option is selected or "Choose New Change Set first" when there are
  no options. It keeps "Then: <action>." visible for a pending edit action. Confirming a choice never
  saves. Cancel returns to the previous pane state (the same item and tab, or the closed pane) with
  focus on the launching control. Choosing from the bar does
  the same with the new working Change Set.
- **Edit actions without a Change Set.** Edit item, Edit estimate / Create estimate, Retire item, the
  Add ▾ items, Phases, Project setup and the empty-state Add group stay enabled while editing information
  is current. With no chosen Change Set they open the chooser first; choosing or creating one resumes the
  action after the existing eligibility and freshness checks ("Refreshing editing information… <action>
  opens when it is up to date." while the editing snapshot catches up). The estimate editor (slice 9), the
  retirement review and the phase list (slice 10) then open in the pane; Project setup opens as its modal.
- **New Change Set.** Code, reason, internal reason and customer explanation; footer **Cancel** (back to
  the chooser, focus on New Change Set) → **Create Change Set**. Typed text counts as unsaved for the
  guard, and so does a changed reason; the unchanged initial reason is clean. Creating saves the Change Set (**Saved.**), selects it and either
  returns to the previous pane state (from the bar) or resumes the edit action. An editor whose captured
  Change Set is no longer available shows the existing blocker inside the editor; nothing is reassigned.
- **New project (#926).** Creating a project from scratch gives it a top-level group with the
  project name as its title. Add groups and work packages inside it. The group title is stored separately
  from the project name. Creating from a template uses the template's scope.
- **Empty project (#767).** The empty state reads "This project has no scope yet." In View it offers **Add first
  group**, which switches to Editing (asking for the name first when needed) and opens Add group (after the Change Set
  chooser when none is chosen). Cancel returns focus to **Add first group**. Viewers and archived projects see the
  text without the button. In Edit it offers
  **Add first group** (primary), **Add work package** disabled with the visible reason "Create a root group first"
  (ROOT_NOT_GROUP), **New project…** and **Import project…**, each a guarded transition. Creating a
  Change Set from the bar returns to this state with Add group enabled.
- **Item editor** ("Edit item", "Add group", "Add work package"). The pane widens once to the wide
  activity: 920 px by default, clamped to the window minus the 568 px grid allowance (872 px at 1440,
  712 px at 1280), minimum 640 px; a manual resize is saved for this activity only, and leaving restores
  the viewing width. Below 640 px of pane width the form becomes one column and resource rows stack in two
  columns with visible per-field labels (container query). Where even 640 px does not fit beside the grid the pane is the full-width
  view. Footer: note "Estimate inputs and allocations are saved separately." then **Cancel** → **Save
  item** / **Create item**, 9px gaps, the submit button linked to the form (native validation and Enter
  work). Entering the editor focuses Title. Beside the wide pane the grid column can be at its 520 px
  minimum; the grid toolbar then wraps inside its end group, so Details stays reachable.
- **Closing.** Cancel, × and Escape inside the editor make the editor's close request: a clean editor
  closes at once; unsaved work shows today's inline confirmation above the footer ("Discard unsaved
  changes?" **Keep editing** / **Discard changes**, the rest of the editor inert; Escape there means Keep
  editing). × then also closes the pane, Back to grid leaves the full-width view. Every path from outside
  the pane (row, toolbar, tabs, menus, project, mode, Refresh, the amber bar's Change) uses the small
  modal guard. An unknown save outcome offers Retry save / Reload and check / Leave without checking /
  Keep editing; after a profile loss or change the draft stays read-only with Copy entered values and
  Discard changes (ADR-075 §4.8–4.9).
- **After save.** The pane returns to the saved item's details on the tab it showed before (a new item
  on Overview), Edit stays active, **Saved.** appears in the message stack and focus moves to the active
  details tab. After Cancel focus returns to the launcher (Edit item in the pane footer, the Add ▾
  trigger, Change/Choose, Add group), else the row, the Details toggle, then Search.
- **Late completions.** A save that finishes after its session was replaced, or after a project switch,
  never moves the selection or the pane; its notice names the project ("Saved in <project name>.") when
  it belongs to another project. A Change Set created after its chooser session was replaced only refreshes
  and reports; it never becomes the working Change Set. If a chosen or created Change Set stops being offered
  while the chooser waits, the chooser stops waiting and says so.
- **Focus after a continued transition.** After **Discard and continue** focus returns to the control
  that asked (for example the Baselines, Plan or Calculators tab), never to a disabled or removed control; fallbacks
  are the active tab, the Details toggle, then Search. A key or pointer press after Discard and continue (or
  Leave without checking) keeps the user's focus: the fallback never moves it afterwards (#566).
- **Escape priority.** An open guard dialog and a pane editor's inline discard confirmation handle
  Escape (Keep editing) before the guided tour's exit prompt.
- **While a save runs** the pane's ×, Back to grid and Escape show "Wait for the current operation"
  instead of being ignored; Cancel and the primary action are disabled with "Saving…". If the save then
  succeeds, a queued × or Back to grid still applies (the pane closes, or the full-width view is left) and
  replaces the save's own pane navigation; **Saved.** is shown and focus returns to the selected row. After a
  retirement the surviving ancestor is selected and focused; after a new item the previous selection stays. A
  queued Escape adds nothing to the save's own return (ADR-075 §4 item 13).
- **Pane visibility.** Every session end restores the pane's open or closed state from before the session
  (Cancel, Discard and continue into Plan, Baselines or Calculators, a profile change); after a save the pane stays open on
  the saved item, unless a × or Back to grid was queued behind that save (above). A pane editor marks the pane as explicitly shown, so a narrower window turns it into the
  full-width view instead of closing it, and the draft is kept.
- **Narrow pane.** Below 640 px of pane width the resource rows stack in two columns and every field shows its own
  label (Resource n, Phase for resource n, Qualitative only, Assignment n · %), with or without Field help.

## Estimate editor in the pane

D-137 / ADR-075 §3.6–3.10 and §4, D1, delivered in slice 9 (release R2). **Edit estimate** / **Create
estimate** in the item details footer opens the estimate editor as a details-pane activity (a labelled
region named by its title) instead of a modal. Only the host changed: the D-133/D-134 entry rules, the
D-134 layout and the D-135 footer are exactly as approved (ADR-073, ADR-074).

- **Width (D-134, D1).** The editor keeps a 720 px content column (exactly 720 px in the header and footer; a
  scrolling body gives its scrollbar's width from it, as the modal did): header, body, inline confirmation
  and footer share it, with the D-134 control widths (hours 10rem, percentage 8.5rem, weights 8rem,
  selects 18/24rem), help and error lines under their fields and the four-column allocation rows
  (Target · Phase · Hours 11rem · Remove). Entering the editor widens the pane once to the estimate
  activity: 720 px + 40 px padding = 760 px, or the saved `estimateWidth`. A deliberate splitter drag or
  keyboard resize saves `estimateWidth` only; the pane never goes below 760 px for this activity (a
  wider pane keeps the column at its start), and leaving restores the viewing width.
- **Full-width view (D1).** When 760 px does not fit beside the 520 px grid minimum (window minus
  568 px; 712 px at 1280×720) the editor opens as the full-width in-layout view: the grid steps aside,
  the pane bar shows **Back to grid** and ×, and the 720 px column is centred. Below a pane of about 740 px
  (a full-width view on a window under 740 px) the D-134 narrow layout applies (one-column form, two-column allocation rows without headings, the totals on one row down to a 520 px pane, the footer
  note on its own line), as the modal did below 800 px. **Back to grid** ends the session
  (with the inline confirmation for unsaved work) and restores the previous pane state: at 1280 the viewing
  activity fits, so the item details stay docked beside the grid. An editor started from the pane always
  marks the pane presented, so resizing between the docked and full-width presentations keeps the editor
  and its draft.
- **Footer (D-135).** Fixed below the scrolling body: the explanation of the current state (why Save is
  disabled, "Preview current: expected … h · quoted … h.", conflicts, busy states), then **Validate
  calculation** → **Cancel** → **Save estimate**, 9px gaps, each once; Save estimate is a submit button
  linked to the editor's form, and both Validate and Save are described by the explanation. Validate
  scrolls the Proposed calculation into view inside the pane and announces the totals in the footer's
  live region. The explanation stays visible at every window
  width (the modal's ≤ 800 px rule that hides dialog footer notes does not apply in the pane). On short windows
  (≤ 560 px high, for example 1280×720 at 200 % zoom = 640×360) the header and footer stay fixed around the
  scrolling body; the pane bar, a one-line header (eyebrow and title) and the footer (note beside the actions)
  are compacted so the body keeps room. Fields and the preview totals scrolled into view keep a 12 px margin
  from the fixed parts, and when the whole preview is taller than the visible body its totals come to the top.
- **Unchanged rules.** Preview before save with the draft fingerprint (any change makes the preview
  stale and disables Save), two-decimal ordinary entry, commercial buffer as a percentage (3 + 2 digits,
  fixed % suffix, stored as a decimal rate), six-decimal allocation hours, read-only hours with at least
  two decimals, numeric character filtering with immediate explanation and field-specific limits, the
  legacy size guard, D-089 phase context and the 409 three-way comparison with Reload current / Reapply
  proposed changes next to the conflict.
- **Session.** The ADR-075 §4 session applies as for the item editor: entering focuses the first field
  (Calculator version); Cancel, × and Escape use the inline confirmation; Back to grid with unsaved work
  asks the same way; outside paths use the small modal guard; unknown save outcomes, actor binding and
  the read-only draft after a profile change are unchanged.
- **After save.** The pane returns to the work package on its **Calculation** tab, with focus on that
  tab; Edit stays active and **Saved.** appears in the message stack. At a compact width this also leaves
  the full-width view (the viewing activity fits beside the grid). After Cancel the pane returns to its
  previous state with focus on **Edit estimate** / **Create estimate**.

## Phases and retirement in the pane

D-137 / ADR-075 §3.6, §3.10, §4 and §5, delivered in slice 10 (release R2). The phase list, the phase
editor and the retirement review are wide details-pane activities (labelled regions named by their
titles) instead of modals. D-089 / ADR-045 phase semantics, the retirement operation and the D-135
footer rules are unchanged; only the host changed.

- **Width.** Like the item editor: the wide activity, 920 px by default, clamped to the window minus the
  568 px grid allowance (872 px at 1440, 712 px at 1280), minimum 640 px, with the full-width view where
  even that does not fit; a manual resize is saved for the wide activity, and leaving restores the viewing
  width.
- **Phase list** ("Project phases", eyebrow "Project-level editing"). **Phases** in the toolbar opens it
  for the whole project; no item needs to be selected. The outlined code chips and names have
  separate aligned columns. Open **Technical details** below the name to see the phase revision.
  Each row also shows dates, Phase duration (`n working days` or `—` when a date is missing; D-207) and **Edit <phase name>**. Footer: "Phase saves return
  to this list." then **Close** → **Add phase**, 9px gaps. Entering focuses the first Edit action.
  While editing information refreshes (for example just after a save) Add phase and Edit are disabled and
  described by the visible "Refreshing editing information… Add phase and Edit wait for it." **Close**
  (or Escape inside the list) returns to the previous pane state with focus on **Phases**; × closes the
  pane.
- **Phase editor** ("Add phase" / "Edit phase"). Add phase or Edit replaces the list in the same pane.
  Fields: name, code, parent phase (descendants excluded), position, Start date, End date,
  Phase duration (days) (working days Mon–Fri, inclusive, live-linked with Start date and End date so
  whichever of End date or Phase duration was edited last wins; only the dates are stored; D-207), calendar name and
  notes; the D-089 phase-follow notice stays. Footer: "Saving or Cancel returns to
  the phase list." then **Cancel** → **Save phase** / **Create phase**, 9px gaps; the submit button is
  linked to the form (native validation, Enter). Entering focuses Phase name. An existing-phase 409 shows
  the three-way comparison with Reload current / Reapply proposed changes next to it; phase creation has
  no existing-revision recovery (unchanged).
- **Returning to the list (ADR-075 §4.10).** A phase save returns to the phase list with **Saved.** in the
  message stack and focus on the saved phase's Edit action once the list is current. Scope, Plan, FTE and
  detail data refresh together; work packages, estimates, allocation hours and baselines are never
  rescaled or re-saved (D-089). The editor's Cancel or Escape also returns to the list, with focus on the
  launching Edit or Add phase action (inline confirmation first for unsaved work). × closes the pane and
  Back to grid leaves the full-width view, as for other editors.
- **Retirement review** ("Retire scope", eyebrow "Retirement review"). **Retire item** in the item details
  footer opens it. A destructive notice (icon, error colours and the words "Retirement is permanent.") heads
  the body. The server preview lists the complete subtree: outline code and title, group or work package
  and the item revision checked, the proposed state and whether an active estimate retires in the same
  save with its estimate revision, then "n scope items · m active estimates · checked at Saved state n".
  The retirement reason (default Scope removed) and the acknowledgement "I reviewed every listed item and
  understand that retirement cannot be undone." follow; the acknowledgement is bound to that exact preview
  (sequence, items and base revisions). Footer: the reason Confirm is unavailable (or "Retirement cannot be
  undone."), then **Refresh preview** → **Cancel** → **Confirm retirement** (destructive styling), 9px
  gaps; Confirm submits the review form and is described by the footer note and the warning. Entering
  focuses the heading (the preview may still be loading).
- **Pending preview and conflicts.** Loading or refreshing the preview is a running operation: Cancel is
  disabled and every outside transition waits with "Checking the complete scope and estimate revisions…".
  A save that meets a changed project returns 409: nothing is retired, the table compares the originally
  loaded titles with the current ones, the acknowledgement is cleared and disabled, and **Refresh
  retirement preview** loads the current subtree for a renewed review. Any explicit refresh clears the
  acknowledgement.
- **After retirement.** The nearest surviving ancestor is selected and its row takes focus (the pane footer
  when the row is not rendered); after a top-level retirement the selection clears and focus moves to the
  Details toggle, then Search. Edit stays active and **Saved.** appears in the message stack.
- **Session.** The ADR-075 §4 session applies as for the other pane editors: the guard from outside the
  pane, the inline confirmation for unsaved phase drafts, unknown save outcomes (Retry save with the same
  request ID and actor), and the read-only draft with Copy entered values and Discard changes after a
  profile change (Discard then ends the session; the phase list does not reopen outside Edit). The
  retirement review holds no draft: changing the reason or the acknowledgement is not unsaved work.

## Estimates

M4B implements this review on the shared Scope route. Profiles are selected by the
stable calculator-family key, with actual model and lookup versions displayed per
estimate. Group results sum only matching work-package estimates; inputs, components,
and scenarios are not aggregated. Cells and rows open the details pane on its Calculation tab (Enter
moves focus to it; a pointer click keeps focus in the grid).
Unestimated scope is reviewed on the Scope tab. CSV export includes the current mode's
columns and filtered, expanded hierarchy rows with project/snapshot provenance and
spreadsheet-safe text. All six decimal places are preserved, trimming only trailing
zeroes in the grid. Real-source validation and human usability acceptance remain
separate from the synthetic automated checks.

Purpose: inspect the calculation basis for many comparable work packages at once.

Controls:

```text
Calculator profile
Display: Inputs | Components | Results | All
Hierarchy/filter context
```

The grid shows only fields relevant to the selected profile. It must not merge Legacy
PSP, Direct Hours, and future unrelated profile inputs into one giant sparse table.

Editable inputs and read-only calculated fields must be visually distinguishable without relying solely on color.

Switching between Scope and Estimates preserves:

- expanded nodes;
- filters;
- search;
- selected item;
- current project;
- relevant scroll position where practical.

## Phases view

V0 supports:

- list/tree of phases;
- manual create;
- manual edit through immutable revisions;
- start/finish/duration/calendar metadata;
- view of affected work packages and allocation totals.

In Edit mode, **Phases** opens the phase editor. **Ends with milestone** marks the
phase’s end date. The optional **Milestone label** is limited to 12 characters and
defaults to the phase’s short name. **Remove phase** asks for confirmation, moves
direct children up one level, and is blocked while current allocations or resource
assignments reference the phase.

A development/admin-only scripted TSV/CSV load may be used to seed source phases.

## Baselines

M5 provides a third workspace view on the existing route. The library exposes exact
snapshot membership, totals and local actor/source context. Creation requires a
successful preflight and deliberate confirmation; a changed project sequence requires
validation again. The comparison uses one stored-value ledger and supports all five
metrics, summary grouping, branch/search filters, changed-only display, and exact
contribution ledgers. Filters change the displayed rows, not project reconciliation.
Phase and resource ledgers remain separate. Tables paginate at 50 rows and the report
download contains complete data. Tags and Change Set context are visibly non-additive;
nested hierarchy rows cannot be summed together. Repeated identifier warnings are
grouped in one counted message with their complete messages retained. Other
calculation warnings remain visible.

**Layout (D-137 / ADR-075 §2, slice 13b).** The Baselines tab uses the shared frame without a
visible title row (sr-only `h1` "Baselines"; the project is named in the project switcher):

- **Message stack:** "Saved." after a baseline is created; a failed comparison as an error with
  **Retry comparison**; a reconciliation failure as an error ("Totals do not match."); identifier
  warnings as one warning "Identifier warnings (n)." with **Show details** / **Hide details**
  (`aria-expanded`, `aria-controls`), which reveals the complete list in the card body above the
  sub-tabs (the message area is height-capped); every other comparison warning as its own bar.
- **Summary bar** (once the comparison loaded): **Baseline A** h · **Baseline B** h ·
  **B − A** h · reconciliation in words ("The change adds up exactly" or "Totals do not match",
  the icon and colour only repeat it) · **View all contributions**. Beside a docked pane it becomes two
  rows: A · B · B − A, then the reconciliation words and View all contributions.
- **Toolbar** (one row at 1280 px and wider without the pane): **Baseline A** → **Baseline B**,
  **Metric** (each keeps its field help); at the right **Refresh** (icon), **Export ▾** and
  **Create baseline** (primary; its validation and confirmation stay a modal). Export ▾ offers
  **Open customer report (new tab)** (a link with `target="_blank"`), **Download comparison report
  (.md)** and **Download resource CSV**; file names and content are unchanged. It is disabled until a
  comparison has loaded; a tooltip and a screen-reader description give the reason.
- **Create baseline** (#828, #849, #1036): On Baselines, switch to Editing with the Mode control.
  The action appears in the main area for the first baseline and in the toolbar thereafter.
  In Viewing, editors see “Switch to Editing to create a baseline.” in both states.
  Saved baselines and comparisons stay read-only.
- **Beside the pane** (1280×720 with Contributions open): Baseline A → B on one toolbar row, Metric
  with Refresh, Export ▾ and Create baseline on the next; the six sub-tabs on one row; search and
  Changed only on one row, so at least one comparison row stays visible.
- **Card body:** the **Baseline library** as a collapsible section, open when fewer than two
  baselines exist; then the comparison sub-tabs **Summary · Work packages · Components · Phases ·
  Resources · Change Sets**, each keeping its own search, Changed only, Group comparison /
  Comparison branch and pagination. With fewer than two baselines the body explains that a
  comparison needs two. F6 treats this body as the grid region and lands on the selected sub-tab.
- **Status bar:** "n baselines · Comparing A to B · metric", the pair and metric only once the comparison
  loaded; the mode shows "Editing paused" while an Edit session is kept.

**Details pane on Baselines.** The pane shows only two non-modal activities, each opened
explicitly, and is otherwise not rendered. They never change the Scope pane's stored open state:

- **Baseline details** (viewing width, 560 px by default): **Inspect <version or name>** in the
  library. Header "Baseline details" with the baseline name and version; saved state, phase
  resolution, actor, member counts, stored totals, source / Change Set context and the
  **Technical details** disclosure with every pinned revision. The inspected row is marked
  in the library.
- **Contributions** (wide activity, 900–960 px when space allows, at least 640 px): **View all
  contributions** or any summary, work package, component, phase or resource drill-down. The ×
  keeps the name **Close contributions**; the reconciliation line keeps `data-tour=
  "contributions-read"`. It is bound to project + A + B + metric + selection: choosing another
  drill-down replaces it, and changing A, B or the metric (or the project) clears it. Sub-tab,
  search and filter changes keep it.
- Opening an activity moves focus to its heading. A long heading (a full ancestor path, a long
  baseline name) is capped at two lines and, while cut, repeated in full at the top of the scrolling
  body, so the body and the fixed D-135 footer stay visible at 1280×720.
- **Close** (D-135 footer, with an "Immutable baseline revisions" note), ×, Escape inside the pane
  and, in the full-width view, Back to grid close the activity. After the pane has unmounted and the
  layout has updated, focus returns to the launcher when it is shown, otherwise to **View all
  contributions** (then the library bar, then Create baseline); focus the user moved elsewhere (for
  example to Metric, whose change cleared the ledger) stays where it is. Opening one activity
  replaces the other. At a width where the activity minimum does not fit, it is the full-width view.

**Open customer report (new tab)** in Export ▾ opens a plain-language report in a new tab for the
selected A → B direction and metric ([ADR-055](adr/ADR-055-customer-delta-report.md),
D-109). It offers HTML printing, PDF through the browser print dialog, and Excel
(.xlsx), with branch depth and an explicit internal-reasons option. The report
rounds exact ledger values to whole hours for display. It marks small nonzero changes
as `+<1` or `−<1` and prints a rounding note below the summary totals. Excel keeps the
underlying numbers and uses whole-hours number formats. The report includes printed
limitations and overlap notes and omits engineering identifiers. If configured, the
company logo appears above the A/B legend on screen and in print/PDF (D-225). Browser headers and footers must be disabled before sharing
a PDF. Phase allocations, resource demand, calculator profiles and component details
remain in the comparison and unchanged Markdown evidence download.

**Report contents** lists the main report and appendix elements, all ticked initially.
**Apply options** saves the selection in the report address alongside branch depth,
internal reasons and chosen groups. Unticked elements are omitted on screen and in
print/PDF. The header, rounding note, reconciliation warning and baseline direction note
stay when applicable. If nothing is ticked, the screen shows a hint beside the remaining
content. The appendix starts on a new A4 page when main content is present and follows the
header and notices when printed on its own. Excel always includes the full report.

The first estimate on existing scope is labelled ESTIMATE ADDED (ESTIMATE REMOVED
in reverse). If a historical estimate's quoted effort differs from expected effort
plus contingency plus buffer, QUOTED_EFFORT shows stored quoted totals for that work
package on both sides. A visible warning identifies the baseline and estimate revision
and explains that component breakdown and cause attribution are unavailable. Other
work packages retain their component details, and project totals still reconcile.

## M6 implemented editing workflow

While Edit is active, the amber editing bar under the tabs (the first entry of the message
stack, D-137 / ADR-075 slice 3) reads **Editing as <name> · Change Set <code> · Change** (slice 8;
before a choice "Reason for change: none chosen yet · Choose reason"), with a pencil icon and the `--editing-bar-*` amber tokens and dark text in both themes. It
replaces the former yellow **Editing** chip, stays visible while Edit is active and is absent in
View, Baselines, Plan and Calculators. It is a labelled group ("Edit mode"), not a live region; a separate polite status
beside the mode control announces each mode change ("Edit mode on", "Viewing", "Editing paused"). **Choose reason** or **Change**
opens the Change Set chooser in the details pane, which also creates new Change Sets. Slice 5 removes the separate
editing toolbar row and places commands in the tab toolbar. **New project** and
**Import project** moved to the project switcher (slice 4).

In Edit mode, the Scope and Estimates toolbars offer **Add ▾**, **Phases** and
**Project setup**. Item actions are in the item details footer: open a row, then
choose **Edit item**, **Edit estimate** / **Create estimate**, or **Retire item**.
An edit action without a chosen Change Set opens the Change Set chooser first and continues after the
choice. View is the default and every successful save closes its
editor and shows **Saved.**, preserving Edit mode, the
amber editing bar and workspace context (D-100 / ADR-048). Cancel, discard and close
also keep Edit active. The selected Change Set stays visible and changeable in the
amber editing bar and applies to subsequent saves; choosing or creating another in the chooser changes that
selection. No per-project Allow multi-edit setting or extra switch is needed (D-090
superseded). Edit ends on explicitly switching to Viewing, a project change (except successful Create project, below) or loss of the named local
profile; a page reload starts in View. Scope/Estimates switches retain Edit.
Plan, Progress, Staffing and History pause editing with a visible explanation. Baselines lets project editors switch modes and create a baseline. Returning to Scope or Estimates preserves the current Editing choice.
The split mode control (D-143 / ADR-078, amending D-137) shows an eye or pencil icon and
state **Viewing**, **Editing** or **Editing paused**; in Edit it uses the amber editing tokens.
Clicking the label switches Viewing ↔ Editing through the existing guards; `M` does the same.
The toggle’s accessible name is **Viewing: switch to Editing**, **Editing: switch to Viewing**
or **Editing paused: switch to Editing**. A separate chevron named **Mode options** opens the
menu; ArrowDown on the toggle opens it too. The wrapper is named **Mode control**; the popup
group **Mode** holds two buttons, **Viewing** ("Read only. Prevents accidental
edits.") and **Editing** ("Saves are recorded in a Change Set under your name.", or "Name required
to edit. You are asked for it first." before a profile exists); `aria-pressed` marks the current
mode. Both halves are natively disabled with a visible reason beside the control (wrapping to two lines rather than being
cut off), also its accessible description:
"Plan is read-only", "Progress is read-only", "Staffing is read-only", "History is read-only", "Archived projects are read-only" or "No project
selected". While the project list is still loading it is disabled without a reason. Leaving Edit
stays possible while Edit is active. Inside the amber bar, focus rings use the dark editing text colour
(`--editing-bar-focus`, at least 3:1 on the amber surface in both themes). The mode prevents accidental edits;
it is not authorization.
D-119 / [ADR-061](adr/ADR-061-legacy-blank-type-unknown-size-guard.md) adds a size-field
error for a blank Legacy work package type with unknown nonnumeric size text. The
editor mirrors the server rule and disables preview/save until corrected. Blank,
known and numeric sizes with blank type retain their accepted behavior. Existing
affected records show a derived read-only notice in the estimate editor, item details pane
and the Estimates tab; no stored warnings or results are rewritten. Retirement
remains available. New transfer/refresh calculations use the same guard;
unchanged refresh carry-over and committed-request replay remain allowed.

Scope and estimate forms have separate explicit saves; there is no combined save
that can partially succeed. Unsaved drafts require deliberate discard.

Estimate forms expose maintained model inputs, explicit supported calculator
selection, and a reasoned legacy override. A current server preview is required
before Save; totals, components and trace are read-only. Manual phase allocations show
allocated, expected and remaining hours and warn when the allocated hours exceed
expected effort. Enter hours or a percentage of expected hours. A percentage is
converted to fixed hours at six decimal places. For calculated effort, use a
preview to refresh the expected hours after changing calculation inputs. Allocate
remaining adds the hours still available for the row's target. Split evenly is
available for distinct current phases on the same expected-effort target and gives
the last row the rounding remainder. Existing phase pins carry forward unchanged;
changing an allocation or assignment requires an explicit current phase choice.
Editing phase duration never silently repins estimates or resource demand.

Saved decimals initialize editor drafts without trailing zeroes through the shared exact
formatter `significantDecimal` (`src/shared/decimal-text.ts`, #925):
`40.000000` → `40`, `52.800000` → `52.8`. This covers both calculator families (including
PERT line hours and configured quantities), overrides, allocation hours (also when the
single allocation follows the preview's expected effort), phase working hours and
assignment percentages (saved units are compared without trailing zeroes, so a retyped
unchanged percentage leaves the form clean). Read-only displays of stored decimals (details
pane saved inputs, item history scalars, the import preview) use the same rule. Displays
that round keep their rounding and then drop trailing zeros: grid, summary tiles and
Progress hours round to one place (`12.04` → `12`, `12.46` → `12.5`), Staffing FTE to two
places (`1.00` → `1`) and the Plan length to one place in weeks (`~4 weeks`). The estimate
editor's totals are exact and no longer padded to two places. Only money or percent columns
aligned on purpose may keep a fixed decimal count.
Untouched drafts stay clean; blank, null and explicit zero remain distinct.
Storage and delta Markdown reports retain their original precision/text.
Assignment percentage inputs validate before submission: use a positive percentage
with at most 2 decimal places (up to 9999999.99%). Blank, zero, exponent notation,
comma decimals and percent suffixes are rejected; values above 100% remain valid.
Field help says "Positive staffing percentage over the selected phase, with at most
2 decimal places. Blank and 0 are rejected." Server validation gives percentage
guidance and explains the API's four-decimal FTE storage (20% = 0.2 FTE).
Repeatable allocation rows show Target / Phase / Hours headings once. Resource rows
show Resource / Phase / Qualitative only / Assignment · % once. Row-numbered field
names and removal names remain available to assistive technology, tour selectors and
browser tests; per-field validation and help keep their associations. Remove is the
short visible row action. These lists retain aligned columns at compact-laptop width.

Guided-tour explanation steps outline compact read regions rather than actionable
controls. Preview review outlines the proposed effort totals, then Next reaches the
save instruction. An already-present successful save notice completes that save
step even if the button has disappeared. Ordinary action steps still require their
real interaction; this does not replay a save. The staffing steps that accept already-open details
accept only the practice item's (Control logic) details. A step reached with the tour's Back whose
result is already shown waits instead of completing by itself, says "This step is already done.
Choose Next to continue." (also announced) and offers Next (ADR-075 §4 item 13).

Conflicts compare original, proposed and current values. Reload discards the draft;
Reapply loads fresh revisions and restores only deliberately changed fields, followed
by another explicit Save and, for estimates, preview. Distinct calculator input keys
are preserved independently. Incompatible concurrent model/override changes require
reload. Identical lost-response retries reuse their request ID.

Retirement lists the complete subtree and active estimates, then requires an
acknowledgement of that exact preview. Automatic focus/reconnect refresh is disabled;
explicit refresh clears the acknowledgement. Scope and active estimates retire in
one transaction. Phase removal is a separate action in the phase editor (D-212).

The practice workflow and exact control locations are in `docs/archive/M6_USER_TEST_GUIDE.md`.

### Baseline list

Show:

- baseline name/version;
- snapshot sequence;
- created date;
- local actor/assurance;
- project totals by supported metric;
- source/import context.

### Create baseline

- validation preflight;
- clear list of blocking errors;
- confirmation;
- no waivers.

### Delta Analysis

Controls:

- Baseline A;
- Baseline B;
- metric;
- hierarchy level/branch;
- grouping dimension;
- show all / changed only.

Views:

- hierarchy summary;
- major drivers;
- work-package changes;
- component changes;
- moves/renames/renumbering;
- phase changes;
- reconciliation total.

Every summary row drills down to its contributions.

## Editing

V0 editing is single-item except the ADR-046 additive vocabulary batch: one save may
add controlled choices without revising existing entries.

Process:

1. user switches to Edit mode;
2. selects/creates a Change Set in the chooser (or the first edit action opens it);
3. edits one work package/estimate or phase;
4. client submits the loaded base revision and a request ID;
5. save creates immutable revisions;
6. UI returns to the updated item.

On HTTP 409, show:

- value originally loaded;
- user's proposed value;
- current server value;
- cancel/reload;
- deliberate reapply based on the new revision.

Do not silently merge.

### Project setup

Create a project from **New project…** in the project switcher (Edit only) or **Create project** in
an empty workspace. A named local profile is required. Project code and name cannot
be changed later; a code that differs from an existing one only by case, width or
spacing is rejected. Creation uses the ADR-019 bootstrap Change Set and selects the new
project, keeps Editing active and opens **Choose a Change Set** in Details (D-143 / ADR-078).
The notice reads “Project created. Choose a Change Set to start editing (BOOTSTRAP · Create project is available), then open Project setup.”

In Edit mode, choose an open Change Set and open **Project setup** to add tags,
dimensions and their values, and resource types in one save. Staged entries can be
removed before saving. Project dimensions stay fixed after creation. Saved tags,
dimension values and resource types can be renamed or terminally retired, each with
its own save under ADR-059. Tags in category `FEATURE`
appear in the Feature filter. Scope and Delta recognise Machine by the key
`machine` (case-insensitive); Machine normally uses a single-value dimension. A
successful setup save keeps Edit active and the current Change Set selected, like
other editing saves. Cancelling project creation also preserves the current Edit
session; successful creation keeps Editing active and opens the new project’s chooser.

**Billing packages** (D-222 / ADR-118, #1043) is a section of Project setup: a list of the project's billing
packages with **ID** (required, up to 40 characters, unique in the project ignoring case, retired packages
included), **Name** (required, up to 200) and optional **Modul** (up to 100). **Add billing package**, **Change**
and **Retire** each open a small dialog and save on their own under the chosen Change Set. Retiring is final; a
retired package keeps the assignments made before and stays readable in Scope, History and Progress, but cannot be
chosen for new assignments. In the group and work package editor, **Billing package** lists the active packages;
the empty choice reads "Inherited: ID · name" when a group above is assigned, otherwise "Not assigned". The nearest
assignment wins: a work package uses its own package, else the nearest assigned group above it. Scope offers an
optional **Billing package** column (hidden until shown under **Columns**) that shows the effective package ID (with the name in its tooltip) and says "(inherited)" or
"(retired)" in words. History names creations, changes and retirements in plain words. Billing packages and
assignments are not part of the project file, Refresh from file or Copy to another project; Refresh keeps the
assignments of existing items, and older project files still import.

In the work package editor, **New tag…** and **New resource type…** save a name
under the chosen Change Set and select the new choice in the open draft. The draft
can still be edited, saved or discarded. Discarding it leaves the saved project
choice available. **Open Project Setup** beside each picker asks before leaving
with unsaved edits.

**Import project…** sits next to project creation in the project switcher (and **Import project**
in an empty workspace) and uses the same named-profile and
Edit-mode gate. Choose a JSON project-transfer (1.1) or intake (1.0) file, preview its
counts, phase hours, errors, warnings, review notes and estimate rationales, then confirm
the new project's code, name and Change Set reason. Every warning, including each
recalculation and its old/new phase hours, needs acknowledgement. Changing the code or
name requires a fresh preview. Errors block commit. Import creates a new project in one
transaction and opens it with “Project imported”. It records the file checksum; review
notes and rationales are shown only during preview. Limits are 10 MiB, 5,000 scope items
including the root, 1,000 phases and depth 64, plus (D-124) 1,000,000 JSON values, 50,000
entries per array and JSON depth 160. PERCENT rows convert once to hours by largest
remainder at six decimal places. Retrying the same form after a lost response returns
the already imported project.


## Accessibility and density

The axe suite checks main screens and dialogs for serious/critical WCAG A/AA
violations in both themes. Its five `tests/e2e/` partitions are `axe-smoke.spec.ts`
(workspace), `axe-editors.spec.ts`, `axe-reports.spec.ts`, `axe-admin.spec.ts` and
`axe-diagnosis.spec.ts`, with shared assertions in `axe-workflows.ts`. It is a
regression check, not a conformance claim.

After `pnpm build` in an isolated quality container, repeat the full audit with
`A2_AUDIT=after A2_AUDIT_DIR=reports/private/axe pnpm exec playwright test --config config/playwright.config.ts axe- --project chromium --workers 1 --retries 0`.
This selects all partitions and registers 12 audit cases: six full-ledger
width/theme cases and six Diagnosis width/theme cases, including best-practice
checks. See [Testing and acceptance](10_TESTING_AND_ACCEPTANCE.md#browser-tests).

- keyboard-accessible hierarchy and details pane (F6 region cycling, splitter);
- visible focus states;
- tooltips do not contain essential information exclusively;
- labels/icons accompany color;
- compact enough for a 13–14 inch laptop at normal scaling;
- no mobile-phone editing requirement in V0;
- avoid nested cards and oversized whitespace in data-heavy views.

## Keyboard shortcuts and editor defaults (D-143 / ADR-078)

**Help (?) → Keyboard shortcuts** (also `?`) lists the shortcuts and a browser-local
**Single-key shortcuts** switch, on by default. Turning it off disables the character
launchers and their hints, including `?`; editor keys, F6 and Escape stay available.
`M` toggles mode; `g/G` add a group and `w/W` a work package (Shift for top level);
`e` creates/edits the selected work package’s estimate and `i` edits the selected item.
Launchers do nothing during text entry, IME composition, open menus/popups/dialogs/tour
or editors, with Ctrl/Alt/Meta held, on repeat, or when their visible action is unavailable.
Grid focus alone is not selection: Space selects; Enter selects and moves to details.

In an editor’s eligible single-line inputs, **Shift+Enter** invokes **Validate calculation**
and **Enter** invokes the enabled Save/Create action. Estimate Save still requires a
current preview; keyboard preview restores focus to its originating field. Textareas
keep newlines; selects and buttons retain native behaviour. Busy, read-only and inline
confirmation states, nested dialogs/popovers and composition keep their existing guards.
Required fields show a red `*` after the label, alongside native required semantics.

A new estimate defaults to the calculator of the project’s most recently saved current
estimate, when that latest sequence has one editable calculator; otherwise it stays
empty. An applied default focuses the first calculator input. The user can change it.
When a calculator, target and phase are available, the first allocation row is prefilled
with expected effort (Direct Hours follows input; Legacy PSP follows preview). Editing
its hours, adding a second row or removing it ends following; existing estimates do
not follow. Allocations still reconcile to expected effort exactly. See the
[design note](planning/V0_KEYBOARD_AND_MODE.md) for the detailed scope and rules.

## Saved views

Personal/project saved presets are deferred. V0 may remember the last local filters/view in browser storage if implemented simply and schema-versioned.

## Appearance

The **Theme** radio group in the **Settings** (gear) menu offers System default (default),
Light and Dark (D-137; previously the header Appearance select). The menu stays open while a
radio changes the theme. An explicit choice is saved locally under the versioned browser
key `scopesigma.appearance.v1`, shared across tabs for this origin. System mode
follows operating-system color changes. The resolved theme is applied before page
content is painted. When storage is unavailable, switching still works for the
current page; persistence is unavailable.

Both palettes use shared semantic colors across Scope, Estimates,
Baselines, Plan, Calculators, the details pane, dialogs, and route states. Light mode uses the soft
palette accepted with the round-3 redesign mock (D-137 / ADR-075): a grey-blue page
(about `#dfe3e9`), off-white panels and dialogs (about `#f3f4f6`; no pure white
surfaces), grey-blue borders (about `#bec6d1`), tinted table headings, a tinted header
and tab row, and a blue-tinted active tab. Text is about `#1f2733`, muted text about
`#526175` and control borders about `#66758a`, so text keeps at least 4.5:1 and
control borders and focus at least 3:1 against every light surface. Dark mode uses
layered navy surfaces, soft-white text, blue actions/selections, and purple secondary
accents; it is unchanged by the redesign except the tinted active tab. The tokens and
the measured contrast table are recorded in
the 2026-11-05 theme-token record; the full token set with usage rules is
the derived design system in [DESIGN.md](DESIGN.md). The customer report keeps its own
fixed light print palette (ADR-055) in both themes.
Warnings, errors, validation status, and numerical signs retain their explicit
labels. Focus remains visible. Theme changes do not reset project/view/filter
state, change data, or require a database migration.

See `docs/archive/UI_THEME_USER_TEST_GUIDE.md` for the guided appearance check. This user-requested
appearance enhancement does not change M5's separate acceptance gate.

### Field help (D-099)

The **Field help** toggle in the **Help (?)** menu is on by default in View and Edit; it keeps
the menu open and shows On/Off (D-137 moved it from the header; the key is unchanged). Its per-browser
choice is stored as `on`/`off` under `scopesigma.fieldHelp.v1` and shared across tabs;
when off, help triggers are absent. Small labelled help buttons beside selected field
labels and grid headers explain **What it is**, **Expected input** and **Example**.
Hover, keyboard focus or click/tap opens a viewport-clamped tooltip, including inside
scrolling dialogs. Escape, blur, outside click or pointer leave closes it; a short
pointer grace allows entering the bubble. Existing inline notes and validation remain.
Help buttons are separate from labels so label activation still focuses the input.

## Hidden projects and Super admin (D-102/D-103)

The project switcher offers **Show hidden projects**, stored per browser. Hidden
projects carry a text **Hidden** tag; filtering never changes a valid selection.
Without a valid selection the first visible project opens. If all projects are
hidden, the empty state explains the toggle. A selected hidden project stays fully
usable and shows the **Hidden** tag on the switcher and in the status bar (D-137 replaced
the heading notice). In Edit mode the switcher offers **Hide from project list…** with
confirmation, or **Unhide**. Both keep the project and Edit mode open; a failed Unhide is
reported in the message stack. **Visibility history** in the switcher (View and Edit) shows the
sequence, action, actor and timestamp.

The About dialog links to `/admin` only when configured. Without a token configured,
the page explains owner setup and has no admin controls. A token is held in page
memory only and lost on reload. The **Super admin** banner offers **Leave super admin**.
The page explains that this shared secret is not authentication or an account.

**Company logo** appears under the super-admin banner in local mode after entering
the password, or after access management for signed-in System admins. A local
administrator provides **Your name** before saving. Use **Choose file** to preview a
PNG or JPEG up to 1 MB, then **Upload logo** or **Replace logo**. **Remove logo…**
asks for confirmation. The preview shows who uploaded the current logo and when.
The setting applies to the whole installation, and its logo appears in the customer
report header on screen and in print/PDF.

The project table includes creation dates, hidden state, sequences, all project-table
counts and baseline names/sequences. Only hidden projects offer purge, and a named
browser profile is required. The dialog shows code/name, requires the exact code,
explains irreversible deletion and full verified backup, and blocks repeat submission
while working. Results and the immutable purge log show the backup filename and
SHA-256. A lost response is resolved by refreshing the log before retrying.

## Copy to another project (D-192, #603)

In Edit mode, open a group or work package and choose **Copy…** in the details
footer. Choose an active target project and a destination group. A group can become
the root of a target project with no active scope. The copied branch is appended after existing siblings.
In signed-in mode, a Viewer can also open **Copy…** in the source's read-only details
when they have an active destination where they are an Editor or Owner. The target
picker lists destinations they can edit.

**Preview copy** lists phase and resource type matches and the tags and dimension
values that will be added. Choose a target or drop each entry without a match.
Ambiguous names require an explicit target. Update the preview after changing
mappings, then acknowledge any drops before copying. A required allocation missing
hours blocks the next baseline until the hours are allocated.

**Update preview** reads the current source and target. The copy uses the source
revisions shown by the resulting preview. A dimension value key with a different
label in the target blocks copying until the conflict is resolved. Copy skips
retired items and estimates and preserves stored calculation results. Actual effort,
completion, status and outline codes start blank in the target. Copy records a closed
COPY Change Set in the target and returns focus to the source
item’s Copy action.

## Templates (D-192, #604)

In Edit mode, a project Owner can choose **Mark as template…** or **Remove from
templates…** in the project switcher. In local mode, the named profile can change
the setting. The switcher labels template projects. In signed-in mode, everyone
can read visible templates. Editors and Owners retain their existing write
access. Hidden templates stay hidden and are unavailable as copy sources.

Choose **New project from template…** in the switcher to select a template and
enter the new project’s code and name. It starts with the template’s current
phases and active tree, including estimates and resource assignments under the
copy rules above. It copies only the resource types, tags and dimensions used by
the copied tree. The copy creates a single, closed COPY Change Set. The new
project opens in View mode with its own access.

Open **Template library…** from the switcher to search for groups by title,
project code or project name. The library lists active groups directly beneath
each visible template’s project root. Select a group, target project and parent,
then review **Preview copy** before inserting. If the template changes after
preview, use **Update preview** to review its current state.

## Project export (D-104)

The **Export ▾ → Project file (.json)** action in the Scope and Estimates toolbars
is available in View and Edit mode. It saves the current working project as
`<code>-seq<sequence>.scopesigma.json`, including active scope, phases, vocabulary,
estimate inputs and stored results, allocations and resource requirements. Unsaved edits, history, baselines, access grants, project visibility and template settings, and billing packages with their assignments (D-222) are excluded.
The file can be given to an AI model or imported as a new project when the separate
import task ships. Download errors appear inline; projects above the import size limit
show a non-blocking warning after download. Use Download backup for recovery with history.

## Export to Jira (D-198 / ADR-103, #744)

**Export ▾ → Export to Jira…** opens a standard-width native dialog (eyebrow "Export", title "Export to Jira") in View
and Edit, for everyone who may read the project. It is read-only: nothing in the project changes and no record of the
export is kept. Mode in this version: epics and work packages (the mapping and package format are in ADR-103,
"Approved details").

- **Body, in order:** an intro sentence; an info note (icon, `secondary` left border, words "Rovo:") telling the person
  to switch Rovo to **Thinking** mode because Auto mode is unreliable (Rovo is the only route, #753); when the project has work packages directly under the root group, the sentence "N work packages sit
  directly under the project, outside any group. They cannot be exported in this version."; the **Groups** fieldset
  in tree order (the root group is the project and has none), indented 20px per level: per group the title, its active
  work-package count and two worded native checkboxes, **Export** and **Epic** (names "Export <group>", "Epic <group>";
  D-224 / #1040). Sub-groups are nested lists (named "Inside <group>"), so screen readers announce the nesting. Groups
  below a group ticked Export are shown with Export ticked and disabled, "included with the group above". A group ticked
  Export starts with Epic ticked; the person's own Epic ticks win. Each exported work package goes under the nearest Epic
  group above it, which may lie above the exported group. A note above the list explains both ticks. Each group with
  sub-groups has a disclosure button ("Groups inside <group>", `aria-expanded`); **Expand all** and **Collapse all** sit
  above the list, which opens with the top-level groups only; a collapsed group adds "· N ticked groups inside".
- **What will be exported** (after a tick): the totals "N epics · N tasks · N hours" (exact hours); refusals as
  destructive notices with an icon and the words "Export refused:", listing each work package with its group path
  (unallocated hours as "x of y h allocated"; long titles with their character count; phases whose names give the same
  Jira phase label, as "Phase A, Phase B → label"); "Not exported: no Epic group above (N)" (with the hint to tick Epic
  on a group above) and "Not exported: no estimate (N)" as warning notices with their lists. Colour never carries the
  meaning alone.
- **Footer:** the note shows the run label when a package is ready, otherwise the reason ("Tick at least one group.",
  "Preparing the export…", "Correct the listed work packages first."), which is also the accessible description of the
  disabled actions. Actions: **Copy instructions**, **Download instructions (.md)** (focusable,
  `aria-disabled` until a package is ready) and **Close** as the primary action. A persistent `sr-only` status announces
  "Ready to export …", "Export refused …", the copy and the download. A failed copy shows a destructive notice
  ("Try Copy again, or use Download instructions instead.") and leaves the download and Copy available.
- Escape and Close return focus to the Export trigger. Long titles wrap; the group list scrolls inside the dialog
  above 260px.

### Read logged effort from Jira (ADR-105, #746)

In Edit, open **Import ▾ → Read logged effort from Jira…**. Use the normal Change Set chooser and
editor guard. The dialog asks for Jira's issue CSV with Issue key, Time Spent and Labels. Export the
whole Jira project or all issues for the work packages concerned across every phase epic. One epic,
sprint or date range can give a subtotal.

Preview shows the recorded hours, file hours and issue count for each work package with a total.
Hours are displayed with up to two decimals. Comparisons and saves use the full stored precision.
When exported epic rows carry their own logged time, the preview shows how many epics had time skipped (#848).
It lists work packages left unchanged (including **No time logged in the file**) and problem rows
with the issue key and reason. A warning icon and **Lower than recorded** mark decreases, which
start unticked. The mixed-state checkbox in the **Save** heading selects every changed row,
including lower totals, or clears the selection when all are ticked. Rows marked **Already recorded**
have no checkbox. **Save actual effort** applies only ticked changes and is disabled if none are selected. If the project changes after preview, preview again before saving.

### Recorded actual effort (ADR-090)

Work packages record one optional running total in the item editor, after Status. Blank means not recorded; zero means no hours spent. The read-only Actual effort (h) Scope column is hidden by default; its Shown checkbox in Columns persists per browser. Groups sum active matching work packages and mark partially recorded totals. Details and history show actual effort separately from estimates. Actual effort never changes calculations or estimate totals.

### Completion per work package (ADR-104, #790)

Work packages record one optional **Completion (%)** in the item editor, after Actual effort: a number from 0 to 100
with at most two decimals. Blank means not recorded; 0 means not started. Groups reject a value, and a work package
with a value cannot become a group until the value is cleared. The read-only **Completion (%)** Scope column is hidden
by default and switched on in **Columns**; groups show "Not applicable" there. The details pane (Overview) and item
history show it. Completion is carried forward by every revision writer (move, reorder, retirement, refresh import);
copy to another project starts it blank, like actual effort and status. It never changes calculations, estimate totals,
rollups, the Visible rows CSV or the customer report; only the Progress view uses it.

### Contract type (D-211, #934)

Choose **Fixed price** or **Effort based** when creating or editing a work package.
Older work packages show **Not set**. The Scope column and filter show all three
states. The Overview pane, item history, baseline comparison and Staffing cell
details show the saved value.

A new estimate starts with the buffer option for Fixed price and the no-buffer
option for Effort based when the chosen calculator offers commercial mode.
The estimate editor accepts either mode. Saving a contract type on the work
package leaves its existing estimate and results intact.

## Export to MS Project (D-215 / ADR-113, #937)

**Export ▾ → Export to MS Project…** opens a standard-width native dialog (eyebrow "Export", title "Export to MS
Project") in View and Edit, for everyone who may read the project. It reuses the Jira export dialog's layout classes. An
info note names the two saved MS Project import maps ("ScopeSigma first import", "ScopeSigma merge") and the status of
removed items. One radio fieldset, "Export", offers **Whole project** (default) and **Ticked groups**; the latter shows
the nested, collapsible group list of the Jira export with one checkbox per group and no Epic tick (included sub-groups checked and disabled) and a note on work packages outside
any group. "In the file" shows the totals ("5 summary tasks, 9 tasks, 62.75 hours", plus the removed row count). The
footer note shows the file name when ready, else the reason ("Tick at least one group.", "Preparing the export…",
"Nothing to export."), which is also the description of the greyed **Download for MS Project (.xlsx)** button; Close is
the primary action. The status line announces "Ready to export …" and "<file> download started.". The route is read-only
and keeps no record of the export.

## Progress view contract (D-200 / ADR-104, #790–#792; D-218 / ADR-115, #1020)

The TypeScript contract in `src/contracts/progress.ts` is authoritative; this section summarises it. A typed sample
response for building the tab lives in `src/contracts/progress.fixture.ts` (synthetic numbers).

- **Names.** `completionPercent` in the API, contracts and domain; `completion_percent numeric(5,2)` in the database.
  Decimals are strings and are rounded for display only. Percentages use a 0–100 scale and may exceed 100.
- **Module.** `progressFigures(input: ProgressInput): ProgressFigures` in `src/domain/progress/figures.ts`, pure
  (no clock, database, network or React; `today` is a parameter, and `progressStatusDate(today)` in
  `src/domain/progress/calendar.ts` derives the status date). Input: the chosen baseline's phases (dates), its scope
  hierarchy (saved parent IDs, order, codes and titles), its work package members with stored expected effort and
  EXPECTED-category phase allocation hours per phase, the current work packages (active and retired) with contract
  type, actual effort, completion and their dated value history, `today` and an optional `contractType`.
  Result: `today`, `statusDate`, `contractType`, unfiltered `contractCounts`, `nothingRecorded`, project `totals`
  (planned, spent, completed, Complete %, planned by the status date, elapsed share and days, planned start and
  finish, forecast at finish = Σ (hours spent + remaining effort) over the current work packages in the filter,
  D-222 / ADR-118, and the missing-entry counts), `phases` (all baseline phases in order with their
  figures, status and `rows` for scope levels 1–3 in pre-order with `parentId` and `hasChildren`), `withoutPlanned`
  (reason `ADDED_AFTER_BASELINE`, `RETIRED_BEFORE_BASELINE`, `GROUP_IN_BASELINE`, `NO_ESTIMATE_IN_BASELINE` or
  `NO_PHASE_SHARES_IN_BASELINE`; never filtered by contract) and the cumulative `series` (`planned` piecewise
  linear; `spent` and `completed` step lines ending at today). Unscheduled phase shares count in the hour totals and
  stay outside the time series. The plan uses inclusive calendar dates and accrues each day's share by the next
  day. The last recorded change on each local date supplies that date's value.
- **Status** of a phase or row (icon and words), first match wins: No planned hours → Not scheduled → Finished
  (complete ≥ 100 %) → Not started (the phase starts after the status date and nothing is spent or completed) →
  No completion yet (no contributing work package has an effective completion, entered or calculated) → Behind (the
  whole complete %, half up, below the whole elapsed share at the end of the status date) → On track. Level 2 and 3
  rows get `NOT_JUDGED` instead of Behind or On track (D-221 / ADR-117). `completionRecorded` counts work packages
  with an effective completion and `completionCalculated` those whose completion is calculated. The project's `behindPlan` judges dated work on its
  own planned hours: the whole `scheduledCompletePercent` below the whole `scheduledPlannedByPercent`, both shares of the
  dated planned hours, so undated hours never dilute it. When `undatedPlannedHours` is above zero the tile shows those
  two shares; when the dated planned hours are zero both are `null`, `behindPlan` is false and the tile reads "No dated
  planned hours". A dated phase without selected hours reads No planned hours. `contractCounts` count every baseline work package, with or without planned hours.
- **Route.** `GET /api/projects/[projectId]/progress?today=YYYY-MM-DD[&baselineId=…][&timeZone=…][&contract=EFFORT_BASED|FIXED_PRICE|NOT_SET]`,
  project read access (viewer and up when signed in), no lock, no writes. `today` is the viewer's local date;
  `timeZone` (default UTC) turns revision timestamps into dates; `baselineId` defaults to the latest baseline;
  `contract` restricts the figures to one contract type (the current type, the baseline type for a package that
  became a group). Response `{ status: "NO_BASELINE", project, baselines: [] }` or
  `{ status: "READY", project, baselines, baseline, figures, billingPackages }` (`billingPackages`: the Billing packages view, D-222).
- **Wording** (`PROGRESS_WORDING`): "Without planned hours in this baseline" with the five reasons above, the seven
  status words plus "No verdict at this level", "No planned hours", "Not scheduled" and "All work".
- **Weekly hours (D-219 / ADR-116).** Contract `src/contracts/weekly-hours.ts`; pure module
  `weeklyHours(input)` in `src/domain/progress/weekly-hours.ts` (decimal arithmetic, `today` is a parameter) also
  produces the CSV (`weeklyHoursCsv`: UTF-8 BOM, CRLF, formula-safe cells; columns Department/Expertise, Scope item
  code, Scope item, Contract type, one per week, Total hours; week and total cells are plain two-decimal numbers, empty
  for a week without import). Route
  `GET /api/projects/[projectId]/weekly-hours?today=YYYY-MM-DD[&from=…][&to=…][&level=2|3][&contract=…]`, project read
  access, no writes. The Jira preview returns `weeklyImport` (setting, last week, allowed weeks newest first); the
  commit takes `coveredWeek` (a Monday) and the viewer's `timeZone`, refused when it does not match the setting, lies
  before the latest imported week or has not ended.

## Diagnosis (D-165)

Diagnosis opens in a new tab from Help after About, or Open diagnosis in About. It has the wordmark, a permanent open-access privacy note, server/database start times, 24-hour error/warning counts and a 30-minute verbose switch with countdown. The log filters levels (icons and words), source, time, action prefix and project. Auto-refresh is off initially; Load older disables it. A virtualized keyboard grid supports arrows, Home/End, PageUp/PageDown and Enter/Space expansion. Below 900px Time, Level and Action remain; other fields move to details. Details show UTC times, sanitized stack frames and copyable request ids.

Capture sends only catalogue action names and approved labels, ids, HTTP metadata and sanitized error fields, never messages, field values or file contents. The queue holds 200 events, chunks 50 events / 28 KiB UTF-8, strips oversized stacks and retries once. Hidden/pagehide beacons cannot carry attribution headers and are stored without actor. Periodic fetches use keepalive; hide also sends the retained in-flight body, so delivery may duplicate rarely. Refused beacons retain a bounded retry. A 429 drops its batch and pauses all delivery until Retry-After expires. Events queued during that pause are lost if the tab closes before the pause ends. Ingestion is limited to 32 KiB, 450 events per client and 600 per server per sliding minute. `bug.report_link_opened` records activation of the prefilled GitHub link (D-170). Download and restart UI are described below (#113).

Accessibility correction to the #112 brief: `aria-expanded` is on the Time gridcell, with `aria-controls` for the detail row. Axe rejects this attribute on a row inside `role=grid` (it is only valid there for treegrid rows). The log remains a grid as required by ADR-087.

### Diagnosis C (#113)

The workspace status bar shows a `RotateCcw` fact, “Database restarted HH:MM”, directly before the release line for 24 hours after a restart (up to five minutes future clock skew). Its tooltip and accessible text give the full local date; it has no action. The workspace warning says “The database restarted at ‹time›.” with **Open diagnosis (new tab)** and **Dismiss message**. Dismissal is stored per restart in browser local storage, with an in-memory fallback. The Diagnosis page polls status every minute and on focus and shows a non-dismissible warning advising users to check entries around the restart.

**Download log (.txt)** downloads the same filters as the log, oldest first, omitting null and empty fields. Preparing the download disables repeat clicks; success announces the count. A capped download shows a dismissible notice that it holds the newest 50,000 matching entries and advises narrowing filters; failures offer Retry.

Report a bug offers the same JSONL export for the last 30 minutes, all levels and both sources. The user may attach the downloaded file on GitHub; nothing is attached or submitted automatically (D-170).

## Plain wording and dates (#769)

**Saved state n** identifies the project state after a saved change. Hover over it, focus it with the keyboard or tap it to see what the number means. Scope revision and change sequence are under **Technical details**
in the item pane. Item history shows the person on the card and records attribution type
under **Technical details**. Calculator versions put the implementation reference there too.

Workspace timestamps display in the browser’s local time with the UTC value on hover. The customer report and its spreadsheet print timestamps in UTC. Plan bars
and summary tiles show dates such as **5 Oct 2026**. Recorded dates in tables stay ISO
(`2026-10-05`). The phase list and editor use working hours.

The Scope and Estimates summary says **FTE demand in 1 phase**, counting distinct phases.
The details still show demand by resource and phase. Each dialog has one main action,
including **Save name** in **Your name**. A disabled main action uses the existing
disabled surface and readable secondary text in both themes.
