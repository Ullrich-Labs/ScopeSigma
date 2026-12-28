# ScopeΣ Design System

Design rules for the ScopeΣ application UI, extracted from the code on 2026-11-08
(`main@6eb079a`; `src/` unchanged at `b2ca28e`). Read it before any UI work.

It is derived, not an authority. Where it disagrees with the code
(`src/app/styles/`), [07_UI_UX_SPEC.md](07_UI_UX_SPEC.md) or
[ADR-075](adr/ADR-075-workspace-shell-and-details-pane-redesign.md), those win and
this file must be corrected. It covers the app UI and the customer report’s print text minimum.
The report uses its own print palette (ADR-055). Marketing collateral lives under `docs/promotion/`.

## Files

| File | Use |
|---|---|
| `DESIGN.md` (this file) | Usage rules: principles, content, colour, type, layout, states, icons. |
| [docs/design-system/tokens.json](design-system/tokens.json) | Every token with value per theme and a usage note. Machine-readable. |
| [docs/design-system/tokens.css](design-system/tokens.css) | The same tokens as CSS custom properties plus `.type-<style>` classes (e.g. `.type-body`), for prototypes and other tools. |
| [docs/design-system/components.css](design-system/components.css) | Component rules copied from `src/app/styles/` (desktop and the compact tab rules; other compact-window rules stay in the app CSS), colours via tokens only. The `.sd-preview`/`.sd-stack` helpers are for the reference markup only. |
| [docs/design-system/components/](design-system/components/) | One guideline per component with reference markup. |
| [docs/design-system/icons/](design-system/icons/) | The Lucide icons the app uses most, as SVG. |

In the app, use the existing classes and `var(--token)` names from `src/app/styles/`;
never paste hex values. `tokens.css` and `components.css` are for work outside the app
(prototypes, mock-ups, other tools); do not import them into the app.

Components:

- **Navigation:** [AppBar](design-system/components/AppBar.md), [StatusBar](design-system/components/StatusBar.md), [Tabs](design-system/components/Tabs.md)
- **Overlays:** [Dialog](design-system/components/Dialog.md), [Menu](design-system/components/Menu.md)
- **Feedback:** [EditingBar](design-system/components/EditingBar.md), [MessageBar](design-system/components/MessageBar.md), [Notice](design-system/components/Notice.md)
- **Inputs:** [Field](design-system/components/Field.md), [FilterChip](design-system/components/FilterChip.md), [SearchBox](design-system/components/SearchBox.md)
- **Data:** [DiagnosisLog](design-system/components/DiagnosisLog.md), [Grid](design-system/components/Grid.md), [SummaryBar](design-system/components/SummaryBar.md), [Tag](design-system/components/Tag.md)
- **Actions:** [SegmentedControl](design-system/components/SegmentedControl.md), [ToolButton](design-system/components/ToolButton.md)
- **Brand:** [Wordmark](design-system/components/Wordmark.md)

A published, browsable copy (owner access):
<https://claude.ai/artifact/3y3eYnaWAX8YLU4kn5Sbno>. This repository copy is the one
agents use; the published page may lag behind it.

## Keeping it current

A change to a colour, type size, radius or component rule lands in `src/app/styles/`
first. In the same change, update `tokens.json`, `tokens.css` and the affected
component guideline here, and re-check contrast (text ≥4.5:1, borders, icons and focus
≥3:1 in both themes). The measured contrast table for the theme is
ui-theme-tokens.md.

---

## Overview

ScopeΣ is a dense, desktop-first workspace for engineering scope, estimates, baselines and deltas. Its interface is quiet and tabular: soft grey-blue surfaces, one blue accent, one violet second voice, and amber reserved for Edit mode. Everything is built for reading numbers at 1280×720 and up, in light and dark.

## Principles

- **View is the default; editing is an explicit, visible mode.** Amber (`editing-bg`, `editing-border`, `editing-text`) appears only while editing: the editing bar and the Editing mode trigger. Never use amber for decoration, highlights or warnings.
- **Colour never carries meaning alone.** Every coloured state repeats a word, an icon shape, weight or an underline: the active tab has `tab-active-text` *and* weight 650 *and* a 3px `tab-active-line`; a selected row has `surface-selected` *and* a `selection-bar` *and* a double-underlined title; a warning bar has the triangle icon *and* the words.
- **Density over decoration.** 38px rows, 32px toolbar controls, 12–13px text (nothing a user must read is smaller than 12px, #764). No hero imagery, decorative gradients, illustrations or decorative icons in the workspace (the grid indent guides are a functional repeating gradient).
- **Numbers are tabular.** Set every figure with `font-variant-numeric: tabular-nums` (`.numeric`) and right-align hours columns.
- **No pure white surfaces.** Cards and controls use `surface` (`#f3f4f6` light); the page behind them is `workspace`.

## Content fundamentals

- **Plain language over stored codes.** Show "Work package", "Expected effort", "Entered hours", "Approved manual adjustment", never `WORK_PACKAGE`, `EXPECTED` or `MANUAL_OVERRIDE`. Exports and evidence keep the codes; the screen does not.
- **Sentence case** for buttons, tabs, headings and menu items: "Create baseline", "Download backup", "Project setup". Use the established labels **Change Set** and **Saved state**.
- **Verb-first actions, object named:** "Edit item", "Retire item", "Export visible rows (.csv)". Name the file type in export labels.
- **Say what is true and what to do.** "Totals are incomplete … Show missing". "Retirement is permanent." Short, factual, no exclamation marks, no emoji, no apology.
- **Addressing:** the app speaks plainly to "you" ("Your name"), and attributes edits to the named profile. The amber bar shows "Reason for change: none chosen yet" and **Choose reason** before a choice. After confirmation it shows "Editing as **Ana Ruiz** · Change Set **CS-14**" with **Change**.
- **Never claim more than is true.** Local profiles are not authentication: never label them "verified", "signed in" or "secure".
- Use the middle dot `·` to join status facts ("318 rows · Saved state 42 · Viewing") and the arrow `→` for ranges ("1 Oct 2026 → 13 Nov 2026").

## Colour

- **Text:** `text` for content, `text-secondary` for labels and inactive controls, `muted` for captions, codes, units and empty values. All three hold ≥4.5:1 on `surface`, `surface-subtle` and `workspace` in both themes.
- **Surfaces, back to front:** `workspace` (page) → `surface` (cards, rows, controls, menus, dialogs) → `surface-subtle` (inputs inside dialogs, footers) → `surface-heading` (grid headings, dialog header band). Group rows use `surface-group` (`#dfe3e9` light, `#1f2b40` dark — one clear step stronger than `surface` while preserving non-colour cues and WCAG AA contrast, #1039; `--surface-group` must differ from `--surface-hover` by a luminance ratio of at least 1.07 in both themes); hover is `surface-hover`; selection `surface-selected`.
- **Lines:** `line` for structural dividers, `line-subtle` between rows, `control-line` around cards, menus and dialogs, `control-border` around anything interactive (it meets 3:1 on `surface` and on `surface-selected`, so controls on a selected row stay visible).
- **Accent (blue):** `accent` for accent text, links and marks; `accent-fill` + `on-accent` for the one primary action and the avatar; `accent-subtle` for info messages, chips and the Direct estimate tag. In dark, `accent` lightens to `#92bbff` for text while `accent-fill` stays a mid blue under white text.
- **Secondary (violet):** `secondary` / `secondary-subtle` for dialog eyebrows, the active display-mode segment, provenance headings and text selection. Not for actions.
- **Status:** `warning`, `success` and `error`, each with `-subtle` (fill) and `-line` (border). Status is always paired with an icon (TriangleAlert, CircleCheck, CircleAlert) and words. `attention-stripe` marks a row that needs attention; it repeats a Validation text.
- **Brand accent:** `brand-accent` colours "Σ" in the wordmark. In dark it aliases `secondary`.
- **Focus:** a solid 2px `focus` outline, offset 2px (inset −2px inside lists, menus and gridcells so pinned columns and the frame do not clip it (#123)). Blue in light, violet in dark; ≥4.5:1 on every surface. Inside the amber bar the ring is `editing-bar-focus`.

## Typography

- One family: `sans` (Arial, Helvetica, sans-serif) — the system face, no web fonts. `mono` (ui-monospace, Consolas) only for raw JSON and identifiers (`code`).
- Two reading sizes (#764, 2026-11-29): **13px** for everything read as content or operated (`body`, `control` for messages, menus, fields and toolbar buttons, `grid-cell` for rows, every grid cell value including outline codes and the estimate kind, and table bodies) and **12px** for supporting text (`grid-heading` 12px/600 for column headings, `caption` for the status bar, summary and tile labels and units, `hint` under fields, `eyebrow`, menu headings, the Estimates column-kind label and `code`). Nothing a user must read is below 12px; a browser check scans computed sizes on every screen of the axe suite and on Staffing. Table bodies are 13px: cells and row headers of detail tables (`.detail-table`, in the pane, editors, Baselines, Plan and Admin), the item-history field comparison, the edit-conflict table and Staffing date tables; details-pane rows (`.detail-list`), Estimates value buttons and the Profile field are 13px too (the Inputs/Components/Results/All segment stays 12px so the Estimates toolbar keeps its rows at 1280px). Values outside tables are 13px too: tag chips, project and phase code chips (`.identifier-chip`), the pane's outline code, pinned revision ids (`.stable-id`), raw JSON and stack traces, Plan bar labels, and every `input`, `select` and `textarea` (a base rule in `02-base.css`, also inside 12px label text). Column headings, secondary `<small>` lines, disclosures, notes, counts and status badges, chart axis and timeline labels, and action buttons stay `caption` 12px (accessibility audit F-10). `tests/e2e/readable-ui.spec.ts` checks each of these surfaces.
- In the app every interface `font-size` uses one of the theme-independent tokens in `01-theme.css`: `--type-hint`, `--type-caption`, `--type-grid-heading` (12px) and `--type-control`, `--type-grid-cell`, `--type-body` (13px). Headings and figures (14px and up) stay literal. Never add a new literal below 12px. `<small>`, `<sub>` and `<sup>` have an absolute 12px floor in `02-base.css` (the browser default is 0.83em of the parent). `tests/e2e/base-test.ts` runs a guard in every browser test that fails on any visible text below 12px; the customer report screen uses separate typography. Printed customer reports and browser PDFs use at least 12px for all report text, including table headings, notes and chart labels at A4 scale (#830).
- Headings step up modestly: `section-heading` 14px/600, `state-heading` 18px/600, `dialog-title` 19px/700, `page-title` 23px/700 at −0.6px tracking. Workspace tabs carry an sr-only `h1`; there is no large visible heading over the grid.
- `summary-value` 19px/650 tabular for headline figures, with units in `caption` `muted` ("1,284.5 h").
- `eyebrow` 12px uppercase in `secondary` above a dialog title; menu headings 12px/700 uppercase in `muted`.
- Weights in use: 400, 500, 600, 650, 700, 750. Use 650 for active/selected labels and project names, 750 for the wordmark and emphasised names.
- When a project or phase name appears alongside its code, use the outlined code treatment with caption text and a separate space or column. The [AppBar](design-system/components/AppBar.md) and [Dialog](design-system/components/Dialog.md#project-phases) guidelines show how each layout handles long names.

## Spacing, size and layout

- Shell: `app-bar-height` 72px, `tabs-height` 42px, a message stack, the content, `status-bar-height` 22px. Side gutter `space-24` everywhere in the shell.
- Content is a column of a summary bar (`space-10` below) and one grid card holding the toolbar and grid; the details pane docks on the right at full height.
- Toolbar items sit `space-6` apart, separated into groups by a 1px × 22px `line` divider. When they do not fit on one row the toolbar wraps instead of squeezing controls below their minimum (search box 180px) or 24px; icon buttons keep their 32/30px (#147, WCAG 2.5.8). Grid cells pad `space-12` horizontally.
- Controls: `control-height` 32px in toolbars (30px under 1300px width), `control-height-lg` 34px in forms, `control-height-sm` 26px for chips. New controls default to at least `target-min` 24px. Some existing compact targets are smaller (22px message dismiss and editor field help); don't copy them for new controls. Header help is 24×24px and passes by size; narrow filtered headers fit 24px help + 24px funnel + 8px strip with no gap in 56px (38px row), with no spacing claim; the 8px column resizers rely on the equivalent Columns dialog controls (#124). Its toolbar trigger stays focusable with `aria-disabled` and "No columns to show or size" as title and description when no grid is shown; activation does nothing and any open request is cleared.
- Budget for 1280×720: under 1300px width the summary bar, toolbar and editing bar tighten; keep at least three grid rows visible in Edit.
- At ≤ 320 px height (400 % zoom, WCAG 1.4.10, #122), the page scrolls, chrome scrolls away and the content area is one viewport tall; a full-width details pane gets its own viewport.

## Shape and depth

- `radius-md` 4px is the default for controls; `radius-lg` 5px for message bars and menu items; `radius-xl` 6px for cards and the app-bar controls; `radius-2xl` 8px for menus, popovers and dialogs; `radius-pill` for the avatar, chips and counts.
- Borders do the separating; shadows only lift what floats: `elevation-popover` for menus and panels, `elevation-dialog` for modals over `backdrop`, `elevation-sticky` on the pinned Title column. Cards have no shadow.

## States

- Hover: `surface-hover` fill and `control-hover` border. Pressed/selected: `surface-selected`, `tab-active-bg` or `secondary-subtle` plus a heavier weight.
- Disabled: a main action uses opaque `surface-subtle` and `text-secondary` to keep its label readable in both themes. Other buttons use .45 opacity and triggers can use `surface-subtle` with `muted` text. Give the reason nearby.
- Destructive: `danger-action` (`error-subtle` fill, `error-line` border, `error` label). A destructive review adds a 3px `error` left stripe, a CircleAlert icon and the words "… is permanent".
- Stale: a dashed border on `warning-subtle` (a filter chip whose value no longer exists).
- Required: a red `*` after the label (`.required-marker`, `aria-hidden`); the glyph carries the meaning and native `required` the semantics (D-143). No legend.
- Shortcuts: controls with a shortcut carry `aria-keyshortcuts` and a `title`; menus show a `.shortcut-hint` key. Help ▾ → Keyboard shortcuts is the reference, with a switch to turn single-key shortcuts off (WCAG 2.1.4).

## Iconography

- **Lucide** (`lucide-react`), outline style, 2px stroke, round caps and joins, `currentColor`. Size 14–16px in controls and messages, 13px in grid cells.
- Icons accompany words; an icon-only button always has an accessible name and a visible tip (`ControlTip`, `.has-tip`) that shows on hover **and** keyboard focus, below the control on `surface` with `control-line` and a popover shadow, 12px; Escape hides it without stopping the key. Do not rely on the native `title`. Columns and Refresh show their names from 1280px on Scope (#768) and 1440px on Estimates (#829). The Edit-mode Import menu shows its name from 1440px on both views (#824). Estimates fits one row at 1280px with Details closed. The toolbar can wrap when a docked pane or active filters leave less room. A disabled control's tip names the control and the reason ("Narrow details pane · minimum width for this activity"). No emoji, no duotone icons; outline by default, filled (`fill: currentColor`) only to mark an active state, such as an active column funnel.
- Common glyphs: ChevronDown (menus), ChevronRight (tree expand), X (dismiss/close), RefreshCw (refresh), TriangleAlert (warning, partial), CircleAlert (error, destructive), CircleCheck (valid), Info, Plus (add), Download (export), Search, Funnel (column filter), Pencil (edit), Sigma (Rolled-up), CircleDot (Direct estimate), PanelRight (details pane), CircleHelp (help), Users (Share project).
- Standalone SVGs of these are in [docs/design-system/icons/](design-system/icons/).

## Wordmark

- The wordmark is type, not an image (Σ is Greek capital sigma U+03A3, not a math symbol or an E): "Scope" in `text` and "Σ" in `brand-accent`, set in `wordmark` (25px/750, −1px tracking). The app bar shows the wordmark only, with no attribution line (D-150). The only drawn mark is the favicon (`src/app/icon.svg`): the accent Σ as a stroked path in lavender `#c3adff` on the navy `#141e31` tile, so it renders without a font. Never draw any other logo or symbol.

## Do / don't

- Do use one primary action per dialog or view; everything else is a `tool-button`.
- Do keep messages in the message stack under the tabs; don't toast.
- Don't introduce new hues. Map any need to an existing token.
- Don't use decorative left-border accent cards (the destructive notice's 3px error stripe is a functional cue), gradients or drop shadows on cards.
- Don't show stored assurance labels (`LOCAL_UNVERIFIED`) anywhere.

## Calculator catalogue (F-010)

The fifth workspace tab, Calculators, uses the Plan frame and existing tokens. Keyboard focus reveals tabs within a scrolling tab strip. The four summary tiles
precede two surface cards at a 5:7 ratio (16px gap), stacked below 1100px. Version selection uses
`surface-selected`, `selection-bar`, weight 650 and a double underline. Tables have 13px cells,
12px headings and labelled keyboard-scroll regions that contain absolute accessibility labels; facts use 12px secondary labels. The separate
lookup section and native disclosures reveal stored entries/JSON. See
[CalculatorCatalogue](design-system/components/CalculatorCatalogue.md) and the
[approved design](planning/F010_CALCULATOR_CATALOGUE.md). No additional colour tokens.

The Scope grid optionally shows Actual effort (h), hidden initially. Columns controls visibility as well as width; actual hours use the existing hours and partial-total styles.

## Project history

The History tab (D-199) reuses the Plan frame and card. Entries are rows on `surface` separated by `line-subtle`;
each starts with its kind as a word in a neutral pill (`surface-heading` fill, `control-border`, `text-secondary`,
12px/600), never a colour per kind. Titles are 13px/650, summaries 13px `text`, facts 12px `text-secondary` joined by
`·`. A Change Set title is a disclosure button with a ChevronRight that turns 90° when open; hover uses
`surface-hover` and `control-hover`, focus the standard `focus` ring. Expanded events use `.detail-table` inside a
keyboard-scrollable region; identity notes ("as of this change") are 12px `muted`. Filters are labelled native
selects and date inputs (30px, `control-border`). Styles: `src/app/styles/22-project-history.css`. No new tokens.

## Plan timeline

When today lies outside the displayed periods (#767), the Plan's Today label (`.plan-today-label`, the 2px dashed `text`
rule) is pinned to the nearer axis edge (`.plan-today-label--start` / `--end`) with a 12px Lucide ArrowLeft or
ArrowRight pointing outward, beside the text "Today · ‹date›". The summary bar adds a Today tile using the existing tile
styles. Empty-state next steps ("Add first group", "Set phase dates") are standard `ToolButton`s inside the
`StatePanel` action slot. Styles: `src/app/styles/04-plan.css`. No new tokens.

The Phase column (heading and phase labels) is frozen while the timeline scrolls sideways (#932): `position:sticky`
at the left edge on `surface` (`surface-group` for parent phases, `surface-heading` for the heading), with the grid's
`shadow-sticky` edge. Bars, the Today line and the Today label pass underneath it.

Plan and Progress use the same native **Timeline** select (#933) with a visible label,
a 30 px control, the standard keyboard focus ring and the existing control tokens.
Calendar ticks and marks share a linear day scale. Coarser periods reduce the minimum
chart width. Progress spaces the tick labels so they remain legible on both charts.

## Progress view

The Progress tab (D-200, #792; redesigned by D-218 / ADR-115, #1020) reuses the workspace frame, the summary bar
treatment and the `.review-modes` segmented control; styles live in `src/app/styles/23-progress.css`. The toolbar holds
Baseline, the **Show** contract filter, the status date and Refresh progress (with a `ControlTip`). The four tiles
(Complete, Hours spent, Forecast at finish, Timeline) are a `dl` with 13px labels; flags are a Lucide icon plus words
(TriangleAlert for warnings, CircleCheck for good news), and `warning` and `success` only tint the icon and text.
Statuses use the same rule: CircleCheck for Finished and On track, TriangleAlert for Behind, Circle for Not started,
CircleMinus for No completion yet, Not scheduled and No planned hours; "· partial" follows in `muted`. Level 2 and 3
rows get no Behind / On track verdict (D-221 / ADR-117): the Status cell shows a `muted` "–" with the hidden words "No
verdict at this level". A Complete figure that includes a completion calculated from hours spent is followed by
**calc.** (`.progress-calc`: `muted`, caption size) with the counts in its tooltip and hidden text; the Complete column
is 96 px (92 px below 1 150 px) so "100% calc." fits. The Complete tile says "calc. from hours spent" in its detail.

The Plan view is a Gantt table: a sticky left block (640 px; 720 px from 1 500 px; 480 px below 1 150 px where Planned h is hidden) on
`surface` with the `shadow-sticky` edge, phase rows on `surface-group` with semibold names, scope rows indented 12px
per level with the code in `muted` caption size. Expand buttons use ChevronRight rotated when open. Bars use a
`control-border` outline on `surface-heading`, filled with `accent-fill` to the Complete share and followed by the
percentage in `text-secondary`. Period lines sit under the bars and labels; the status-date line is a 2px dashed `secondary` rule with a pill label
(`secondary-subtle` fill, `secondary` text and outline), pinned with an arrow at the edge when outside the range.
Trend lines differ by dash and marker as well as colour: Planned dashed `text-secondary`, Spent solid `accent` with a
round marker, Completed solid `secondary` with a square marker; each ends in a direct label with a `surface` halo (`paint-order: stroke`), and the status date uses
the same dashed `secondary` rule. Table cells are 13px; axis, legend, chart value labels and notes are 12px. The list
of work packages without planned hours and the calculation notes are native `details` at the bottom, collapsed.

Hours by week (D-219, #1021) reuses the Gantt's sticky name column, twisty and code styles in a plain table
(`.progress-hours`): the name and In period h columns stick on `surface` with the `shadow-sticky` edge, the total row is
semibold on `surface-group`, Department/Expertise rows are semibold, week columns are 13px tabular numbers with a 12px
`muted` caption (date, "opening" or "no import"). Corrections add "*" and a hidden "(correction)" and are never shown
by colour alone; "no import" cells show "–" with hidden text. The blocked panel centres a Lucide Lock over the heading,
the text and its actions. Before any week is recorded, a plain note explains how to start or where to turn on Weekly
hours import. Date pickers, presets and scope levels are disabled and reference that note. Disabled week pickers
use `surface-subtle`, `line` and `muted`. The export button uses `aria-disabled` (reduced opacity, `not-allowed` cursor) so its reason
stays reachable. In the Jira dialog the week question is a native select with its label on one line and a 12px note.
Close a week by hand (D-223) reuses that week-question layout in a standard `EditorModal`. Its two entry actions sit in
`.progress-hours__week-actions` (wrapping flex, 6px × 8px gaps): centred below the empty note or in the blocked panel, where Import is the main
action, and right-aligned inside the warning note as secondary tool buttons.
**Copy for workbook** (#1044) is a secondary tool button beside CSV. It opens the standard Menu with the current
row count and selection in its hints. A 12px `text-secondary` status with a Lucide Check follows CSV on success.
Clipboard fallback and unassigned work use the standard `EditorModal`. The fallback selects its read-only monospace
text on opening and allows horizontal scrolling. Unassigned items use **Open in Scope** text actions.
The Hours by week footer uses a start-aligned secondary ToolButton to close the latest recorded week again.

## Export group lists

The Jira and MS Project export dialogs share one collapsible group list (#1040, D-224). Each group with sub-groups
starts with a 24px disclosure button (Lucide ChevronRight/ChevronDown at 14px in `muted`, `surface-hover` on hover,
`aria-expanded`, named "Groups inside <group>"); a leaf group keeps an equal empty spacer so titles align. **Expand all**
and **Collapse all** are `tool-button`s above the list, which opens with the top-level groups only; a collapsed group adds
"· N ticked groups inside" to its 11px `muted` count. In the Jira export each row ends in two worded native checkboxes,
**Export** and **Epic**, whose accessible names add the group title; a disabled tick turns `text-secondary`.

## Jira logged effort preview

The Editing-only Import menu uses a FileUp icon with a name tip on hover and keyboard focus.
From 1440 px it also shows the Import label and chevron. In the dialog, the secondary Preview
action uses full-strength `text` at weight 600 when enabled and the standard disabled opacity before
a file is chosen. The unchanged and problem headings use the same section-heading typography as Preview.
Hours are tabular, right-aligned, and shown with up to two decimal places. A native mixed-state checkbox
in the Save column header selects or clears changed rows and announces the selected count.

## Staffing machine timeline

The matrix groups phase columns by machine and shows the short phase names.
It hides phases with zero allocated hours across all departments unless the phase is selected. The Hours
view displays whole hours and uses `<1` for non-zero allocations that round
to zero. Hour totals are calculated before rounding. The FTE view keeps two
decimal places of precision and is the only measure that shows Peak FTE. Its
peak phase label includes the machine prefix. Both measures announce exact hours on cell buttons. The matrix retains its inset selection borders and shows working
days in a separate row.

Phase colours cycle through `accent-subtle`, `secondary-subtle`, `success-subtle`
and `warning-subtle` in project phase order. Timeline bars reuse the matrix
fill and show the phase name and dates when they fit. Dashed bars represent
phases with zero allocated hours.

The timeline is the restored per-machine view (#955): one band per machine,
separated by a `line` rule, with the machine name in a sticky left column.
A phase named `M1 - Assembly` belongs to Machine 1; phases without a prefix
share one band. Overlapping phases stack in lanes inside their band. A label
that does not fit its bar sits beside it or in a callout with a leader line.
A phase with Ends with milestone enabled has a diamond on its finish date,
with a drop line and a label below the lanes. The "Timeline dates as a table"
disclosure lists all phases and shows "date n/a" for a milestone without a
usable finish date. Reversed and invalid dates never draw a diamond or extend the axis.

The axis fits the full date span when the timeline has enough width. A narrower
timeline, including when the details pane is open, keeps a minimum track width
based on the span and scrolls when needed. Year labels
sit above single-letter month ticks, with ticks spaced to avoid collisions.
Dotted quarter lines use `line-subtle`, with solid `line` at year boundaries.


## Customer report and company logo

The answer block ends with a 12 px muted rounding note across both columns.
A small nonzero change keeps the usual change weight, with `+<1` or `−<1` on
screen and equivalent spoken text for screen readers. The optional logo sits
above the report legend, aligned right on desktop and left at compact widths.
It fits within 200 × 48 px on screen or 50 × 14 mm in print.

The Admin logo panel uses the standard file picker, primary upload, and inline
removal confirmation. The preview fits inside a 240 × 72 px surface with the
standard border. Changes and errors use the existing status and alert styles.
