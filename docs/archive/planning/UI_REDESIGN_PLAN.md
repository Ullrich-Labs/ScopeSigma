# ScopeDelta UI redesign: validation and implementation plan (v2, for owner decision)

Status: v4. Owner approved the design, D1–D5 and the freeze exception on 2026-11-05. D-137/ADR-075 records it in slice 0. No repository change made. Base `main` @ `98ec0bf` (2026-11-05); main is now `a144207` (D-135 dialog actions, D-136 UI routing) — re-check the inventory against the new head in slice 0.

Evidence: mocks in ui-redesign/; inventories and reviews in reports/delivery/2026-11-05/ui-redesign/; run plan ui-redesign-run-plan.md.
- Accepted round-3 mocks: `r3-mock-light.png` and `r3-mock-dark.png` (owner decisions 2026-11-05).
- Read-only inventories:
  - Area A, details pane and editing: GPT-6 Astra xhigh, priority tier, `result-A.md`.
  - Area B, shell, grid, other tabs, dialogs, theme: Claude Opus 5.5, report in the session.
- Dual review of v1:
  - Claude Opus 5.5 via delegate_task. Requested effort high; it self-reported possibly low.
  - GPT-6 Astra: xhigh, read-only, priority tier, verified from the log header, `review-astra.md`.
  - Both verdicts were PROCEED WITH CHANGES. The comparison is in `review-comparison.md`, and all findings are applied below.

## 1. Verdict

The design works for the whole application with the adaptations below.
- **No changes to:** schema, API, migration or calculations.
- **One small functional addition:** the owner-requested Estimate filter (section 5).

The main risk is not visual. Today every editor is a native modal, and the modal's inertness is what protects drafts. A docked pane keeps the grid usable, so one editor-session owner with an explicit guard must exist *before* any editor moves (slice 6).

## 2. Target per page

All tabs share the same frame:
- **App bar:** wordmark, project switcher, mode menu, Help, Settings, avatar.
- **Tabs:** Scope · Estimates · Baselines · Plan.
- **Message stack.**
- **Content:** a left column holding the toolbar, summary bar and grid.
- **Details pane:** full height, from below the tabs down to the status bar.
- **Status bar.**

Every tab keeps an sr-only `h1`. The tour anchor `practice-scope` moves to the grid region, because an invisible heading cannot be outlined.

| Tab | Toolbar (View) | Toolbar additions (Edit) | Summary / messages | Details pane | Status bar |
|---|---|---|---|---|---|
| **Scope** | search, expand/collapse, **Filters ▾** + editable chips, right: Refresh, Export ▾ (Project file .json), Details toggle | Add ▾ (Group, Work package, under selection or at top level), Phases, Project setup | summary tiles keep "partial"; non-dismissible "Totals are incomplete … Show missing" while partial; historical-phase notice as warning bar | item/group details; item, estimate, retirement editors; Change Set chooser; phase list/editor | rows · scope · Snapshot #n (Refreshing… while fetching) · Hidden/Archived · mode · version |
| **Estimates** | same + Profile select + Inputs/Components/Results/All; Export ▾ adds Visible rows (.csv) | same as Scope | profile-scoped summary; info "Groups sum <profile> estimates only" | same pane; opens on Calculation tab | same |
| **Baselines** | Baseline A → B, Metric, right: Refresh, Export ▾ (Open customer report ↗ new tab, Download comparison report .md, Download resource CSV), **Create baseline** | none (Edit paused) | A h · B h · B−A · reconciliation in words; identifier/other warnings as message bars | Baseline details (incl. exact revision membership); Contributions ledger (wide activity) | n baselines · #a→#b · metric · editing paused |
| **Plan** | Refresh only | none (Edit paused) | Start · Finish · Length · Scheduled n of m; info "recorded dates only" | none; toggle not rendered | n phases · m not scheduled |

Baselines body, with every control placed:
- **Baseline library:** a collapsible section, open when there are fewer than 2 baselines, as today.
- **Comparison sub-tabs:** Summary, Work packages, Components, Phases, Resources, Change Sets.
- **Each sub-tab keeps its own controls:** search, Changed only, Group comparison / Comparison branch, pagination.
- **Contributions pane binding:** an open Contributions pane is bound to project + A + B + metric + selection. Changing any of these clears the pane.

Other pages:
- **Admin page:** minimal app bar, restyled.
- **Customer report page:** unchanged (fixed light print page, ADR-055).
- **Error, not-found, empty and loading states:** restyled, one visible heading.
- **Empty project in Edit:** the empty state offers Add group / Add work package, plus New project / Import project.

## 3. Every pop-up and launcher: disposition

**Moves into the details pane:**
- item/group details (today a modal drawer)
- Edit/Create item
- Edit/Create estimate, with preview and conflicts
- Retire item, with review and acknowledgement
- Change Set chooser and New Change Set
- Manage phases and the phase editor
- Baseline details
- Contributions ledger

The full-value cell dialog stays a modal. Its D-135 footer and initial Close focus are newly approved, and a modal never displaces a pane draft (departure D2 in §8).

**Pane footer actions** (the drawer footer approved in `61beff7`, kept fixed):
- Close, then in Edit: Edit item · Edit/Create estimate (work packages only) · Retire item, with 9px gaps.
- No Change Set selected: the action first opens the Change Set chooser. The existing eligibility and freshness gates are unchanged.

**Stays a modal** (established convention for a bounded task or explicit confirmation):
- Your name (D-097)
- About
- Download backup
- Guided tour start
- Hide project confirm
- Purge confirm
- Create baseline
- New project
- Import project
- Refresh from file
- Project setup and its rename/retire confirm (rare and wide; candidate for a later settings page)
- Full-value cell text (D-135 footer, unchanged)
- the guard's "Keep editing / Discard" confirmation

Native file, date and select pickers stay as they are.

**Menus:**
- **Help (?):** Guided tour, Field help on/off, About.
- **Settings (gear):** Theme (System default / Light / Dark), Download backup.
- **Avatar:** Your name.
- **Project switcher:**
  - Show hidden projects toggle
  - Visibility history (available in View too)
  - Project actions in Edit only: New project…, Import project…, Refresh from file… (a write, so not under Export), Hide/Unhide
- **Export ▾:** read-only exports only.

**Popovers:** FTE demand, field-help bubbles, filter dropdowns, tour overlay.

**Notices:**
- Save, refresh, export and import notices: message stack.
- Editing freshness ("Refreshing editing information…", "behind the saved change", Retry): message stack.
- Edit paused: info bar.
- Archived and Hidden: switcher tag + status bar. The mode menu also shows the disabled reason.

## 4. Details pane contract

**Showing and closing**
- **Opens with:** a click on a work package *or group*, Enter on a row, or a calculation cell (opens on Calculation). Arrow keys only move focus.
- **Close:** ×, the Details toggle, or Escape (viewing only).
- **Landmark:** the pane is a labelled non-modal region "Details" and does not trap focus.
- **F6** cycles through app bar, toolbar, grid, pane and status bar.

**Effort section**
- It shows Expected, Contingency, Commercial buffer and Quoted separately, with exact precision (invariant 17).
- The mock's "Buffer +10%" is replaced. No difference is ever labelled "buffer". The summary bar shows hours only.

**Width and splitter**
- **Activity widths** (starting values; slice 7 confirms them with a content audit of tabs, components, allocations, history and conflicts):

  | Activity | Default width | Minimum | Notes |
  |---|---|---|---|
  | Viewing | 560 px | 400 px | today's drawer is 650 px |
  | Estimate editor | content capped at **720 px** (D-134), pane = 720 + padding | — | below that width, see §8 D1 |
  | Item/phase/Change Set editors and Contributions | 900–960 px when space allows | — | today's modal widths; ADR-074 keeps them; container reflow down to ~640 px |

- **Auto-widen:** the pane widens once on entering a wide activity. A manual drag wins; leaving the activity restores the viewing width.
- **Persistence:** key `scopedelta.detailsPane.layout.v1 {viewWidth, editWidth, open}`, written only on user drag. Clamping to the window never overwrites the saved value. No drafts or entities are stored.
- **Splitter:**
  - `role=separator`, named "Resize details pane", with its own Tab stop.
  - Left/Right move 16 px, Shift+Left/Right 64 px. Home/End jump to minimum/maximum. Enter or double-click restores the preferred width.
  - Drag uses pointer capture and is throttled with rAF, to protect D-092's ResizeObserver work on 3,000-row grids.

**Compact 1280×720**
- **Width:** about 1232 px is available.
  - The grid keeps a minimum width.
  - Below it, only Outline + Title stay sticky, temporarily, and saved column widths are kept.
  - Pane forms use container queries, not viewport breakpoints: stacked fields, resource rows and conflict comparisons below about 640 px.
- **Height:** the pane spans full height, so the estimate editor gets about 600 px including its fixed D-134 Preview / Cancel / Save footer.
- **Footer:** every pane activity uses the D-135 pattern: non-scrolling header and footer, scrolling body; Preview/Validate → Cancel (or Close) → Save/Confirm; 9px gaps; each action once; external submit buttons keep their `form` link (native validation and Enter).
- **Below both minima:** the pane becomes a full-width in-layout view with "Back to grid".

**Editor session**
- One editor at a time. It holds stable IDs, captured base revisions, the captured Change Set, draft, preview fingerprint and request ID.
- Background refresh never changes the captured base. A removed target shows an unavailable/conflict state and keeps the proposal.
- A missing, closed or ineligible Change Set shows a visible blocker. Nothing is silently reassigned.

**Guard**
- It applies to every path that leaves or changes the editor:
  - row change, pane tab change, pane close or toggle
  - Viewing switch
  - project switch, New project, Import project, Refresh from file, starting or resuming the guided tour
  - Plan and Baselines
  - explicit Refresh
  - the amber bar's **Change** (Change Set)
  - page unload (`beforeunload` kept)
- Scope ↔ Estimates keeps the editor.
- The guard counts half-typed numeric text as unsaved.
- It offers Keep editing / Discard and continue. It never saves on navigation.
- **Inside the pane** (Cancel, ×, Escape): today's inline discard confirmation, unchanged (inert editor parts, Keep editing restores focus).
- **From outside the pane** (row, tab, menu, project): a small modal with the same wording and behaviour, focus returns to the editor on Keep editing (departure D3).

**Pending and uncertain operations**
- While a save, preview or reload is running, target-changing transitions are blocked. Resizing and inspection stay available.
- A save with an unknown outcome is not a "dirty draft". It offers only:
  - Retry the same save (same command, Change Set and request ID), or
  - Reload and check.
- The text states that discarding cannot undo a save that may already have happened.

**Focus**
- Entering an editor focuses its first meaningful field.
- Keyboard Enter on a row moves focus to the active pane tab. A pointer click keeps focus in the grid.
- Cancel or close returns focus to the pane action or row, falling back to the Details toggle and then Search. This also covers virtualized or removed rows and menu-opened launchers.
- Error focus gets an explicit editor root (today it relies on a form/dialog ancestor).
- Escape priority: field help → menu/confirmation → editor cancel request → pane close. There is no page-wide Escape handler.
- Retained modals keep native focus confinement and restore focus to their menu's trigger.

**After save**
- The editor returns to the saved details tab. The pane and Edit stay active, and "Saved." appears (ADR-048).
- New items open Overview, phase saves return to the phase list, and retirement selects the surviving ancestor.
- Unchanged: preview-before-save, 409 three-way recovery, D-089, D-133/D-134.

**Amber bar**
- "Editing as <name> · Change Set <code> · Change" stays visible even when the pane is closed.

**Profile disappears while a draft is open**
- Edit ends immediately. The draft stays visible read-only (copyable), with Discard only. No resume or replay under another actor (D-100).

## 5. Shell, grid and filters

**Theme**
- The token system is complete and System default already exists, so the soft light palette is a value swap plus new tokens.
- Contrast fixes on the new background: muted text about #526175 (4.9:1), control borders about #66758a (3.6:1).

**Mode menu**
- "Viewing ▾ / Editing", with an accessible name that keeps the D-123 fix intent.
- It is disabled with a visible reason in Baselines, Plan and for archived projects.
- The amber bar replaces the header "Editing" chip.

**Filters** (superseded 2026-11-05: the owner chose multi-select Excel-style checklists, OR within a column and AND across columns; normative in ADR-075 §6)
- **Filters ▾** in the toolbar lists all shared filters on every tab, so Estimates keeps full filter access although its columns differ.
- Header funnels are shortcuts on matching columns: Discipline, Machine, Resources, Phases, Features, Status, Validation, Estimate.
- **Chips:** editable and removable, "Remove filter Discipline: Software", plus Clear all.
- **Keyboard:** funnels share one roving Tab stop in the header. Alt+↓ opens a funnel. Header "?" help stays keyboard reachable in the same header row next to funnel and resizer.
- **Phases filter:** labelled "Phase (allocations or resources)". The cell stays unchanged.
- **Estimate filter:** None / Direct (leaf work packages). Owner-requested, so it is recorded in D-137 as a small domain addition. It is useful as estimation methods grow, even though it overlaps Validation "No estimate" today.

**Grid**
- Keep the "Outline" header (not "#").
- Units go in the header: "Expected (h)".
- Tree with chevrons, folder/file icons and indent guides.
- Muted "—" with sr text "Unassigned".
- Unestimated rows show Estimate "None" (fixes today's wrong "Direct").
- Selection bar and attention stripe.
- User-entered values (discipline, status) are shown exactly as entered (D-111). The mock's sentence case only illustrates entered values.

**Status bar**
- It never claims "up to date".

**Exports**
- Exports keep their wording and file names.

## 6. Decisions to record before coding (docs-only slice 0, dual design review, owner acceptance)

Create **D-137 / ADR-075 "Workspace shell and details-pane redesign"** as a bounded **D-096 freeze amendment**:
- presentation and interaction
- plus the Estimate filter

Amend, in the same slice:
- **D-026 + UI spec:** drawer becomes the docked pane.
- **D-092:** Editing indicator moves to the amber bar; splitter conventions (full-value dialog unchanged, D2).
- **D-100/ADR-048:** Change Set placement, return after save, guarded navigation.
- **D-097/ADR-044:** avatar launcher.
- **D-099/ADR-047:** Help menu; header "?" on hover/focus but reachable by keyboard.
- **D-134/ADR-073 and D-135/ADR-074:** the estimate 720 px cap and fixed-footer pattern carry into the pane (host change only, D1/D4).
- **D-085/ADR-042:** guarded entry to Plan.
- **D-077/ADR-038:** tour through menus and the pane.
- **ADR-008:** tab names.
- **D-102/ADR-049:** switcher placement of the toggle, Hide/Unhide and the Hidden label.
- **D-104/ADR-050:** Export moves to Export ▾.
- **D-109/ADR-055:** report link moves to the menu.
- **D-110/ADR-056:** Refresh from file moves to the switcher.
- **D-091:** About and the build line move to the Help menu and status bar.
- **D-123/ADR-064:** mode-control accessible name.
- **D-111:** new terms.
- **UI spec Appearance + `UI_THEME_USER_TEST_GUIDE.md`.**
- **D-112:** guide recapture and validation re-baseline.

## 7. Implementation slices and releases

Model routing (D-136 amended by D-138 / ADR-076, owner 2026-11-06): Opus 5.5 Medium
owns UI design, planning and visual review. Sol High Standard implements constrained,
Opus-approved designs; material visual decisions return to Opus. Astra Medium Standard
supplies secondary independent review. Fresh sessions follow risk tiers: one Opus review
for small visual slices, one Astra review for small logic/docs/tooling slices, both for
stateful/complex slices and release integration. Explicit runtime settings follow the
owner's global mapping. D-135 / ADR-074 (persistent dialog actions, live since 61beff7)
applies too: retained modals and every pane editor keep their fixed action footers.

Every slice follows the same process:
- `task/<slug>` from the integration head, in its own isolated worktree.
- Full M7 gate.
- Browser check at 1440×900 and 1280×720 in both themes.
- Independent review using the D-138 risk tier.
- It updates **its own** affected tests, tour steps, field help and guide text. Nothing is deferred to a final slice.

Slices touching `globals.css` or the shell are serialized (no parallel lanes). To avoid a mixed old/new UI in the live app during validation, slices integrate on `main` and deploy at **release boundaries** (Q2).

| Release | # | Slice | Key acceptance checks |
|---|---|---|---|
| — | 0 | D-137/ADR-075 + amendments | dual design review, owner acceptance |
| R1 Shell | 1 | Theme tokens, soft light palette, contrast fixes | axe in both themes; text ≥ 4.5:1, controls ≥ 3:1 |
| R1 | 2 | Status bar + message stack (footers and notices merged; non-dismissible partial bar) | about, presentation-follow-ups, tour `save-notice` |
| R1 | 3 | App bar menus, mode menu + amber bar. The amber bar keeps today's working Change Set select until slice 8. tour-dom gains menu support; tour steps updated | guided tour end to end, download-backup, edit-mode-session, keyboard menu tests |
| R1 | 4 | Project switcher (listbox, toggle, history, project actions) + shared test helper | project-admin, project-import/refresh, d089, keyboard and type-ahead |
| R1 | 5 | Tab rename, title-row removal, toolbar (Refresh, Export ▾, Edit commands), summary bar, label pass in docs and guides | renamed specs, plain-language, zero old labels outside exports and history |
| R1 | 6 | Editor session + guard + pending/uncertain handling, extracted while editors stay modal | all save/409/replay tests unchanged; guard, uncertain-save and focus tests |
| R2 Pane | 7 | Docked viewing pane, splitter, persistence, focus contract, content audit of widths, pane-footer check | non-trapping keyboard traversal, pointer/keyboard resize, storage failure, enlarged saved columns, both widths |
| R2 | 8 | Change Set chooser/creation + item/resource editor in the pane; pane header actions | separate saves, guard paths, resource phase conflicts, long titles, empty project |
| R2 | 9 | Estimate editor, preview and conflicts in the pane | both calculator families, stale preview, precision, overrides, lost-response replay, 1280×720 with allocations + override + conflict and the footer visible |
| R2 | 10 | Phase list/editor + retirement in the pane | D-089 consistency, renewed retirement acknowledgement |
| R3 Grid | 11 | Filters ▾, header funnels, chips, Estimate filter (domain + tests) | filter parity, Estimates access, keyboard + axe |
| R3 | 12 | Grid restyle | D-092 resize, field-help, virtual row height |
| R4 | 13a | Estimates toolbar/layout | calculation-review, axe |
| R4 | 13b | Baselines layout, details/ledger in the pane with binding rules | baseline-delta, customer report, m7-accessibility, baseline tour steps |
| R4 | 13c | Plan restyle | plan-view |
| R4 | 14 | Operator guide screenshots (D-112) + validation re-baseline per the impact matrix | guide walkthrough |

Slice 6 ships in R1 (coordinator decision after the slice-0 dual review, 2026-11-05). It has no visible change, because the modal host still blocks the guarded paths. Shipping the session and guard logic early lowers R2 risk, and its guard behaviour becomes user-visible from R2.

About 30 of 36 e2e specs need locator or flow updates; they are listed with file:line in `result-A.md` and the area B report. Field-help IDs and domain unit tests stay unchanged.

## 8. Approved behaviours since the inventory (`61beff7`, D-133/D-134/D-135): preservation and departures

Checked on 2026-11-05 against `main` `a144207` (live and validation `61beff7`).

The changes since the inventory base are `61beff7` (fixed dialog footers), its records, and D-136. D-133/D-134 were already in the inventory base and are reconfirmed here.

**Preserved as they are** (the plan touches only their host or launcher, never their behaviour):
1. **Fixed footer.** The order is Preview/Validate → Cancel → Save/Import/Confirm, with 9px gaps. It applies to every retained modal and to every pane activity (section 4 Footer).
2. **Estimate editor.** It is capped at 720 px, with D-134 control widths, help and error columns.
3. **Commercial buffer.** It is entered as a percentage with a fixed % suffix, 3 integer and 2 decimal digits, and is stored as a decimal rate.
4. **Numeric entry.** The character filter applies, "." is the decimal separator, and field-specific limits stay, so 4800 minutes is still valid.
5. **Precision.** Ordinary inputs and durations allow 2 decimals, and existing values are preserved without rounding. Allocations allow 6 decimals. Editor read-only hours show at least 2 decimals.
6. **Import readiness.** Readiness explanations, warning highlighting, Review warnings navigation and required acknowledgements are kept. Import stays a modal and the redesign only moves its launcher. **The import dialog is not touched while the owner's import-footer retest is pending.**
7. **Accessibility and guards.** Keyboard access, focus restoration (including explicit focus after `showModal`), native form validation, busy/conflict guards and discard confirmation are kept. The owner's 2026-11-04 decision also stands: Escape discards typed text in Your name and Create baseline.
8. **Tests.** `tests/e2e/dialog-footer-check.ts` stays for the retained modals. Slices 7–10 add an equivalent pane-footer check: footer fixed while the body scrolls, buttons visible, no horizontal overflow, at 1920 light and 1280 dark.
9. **Theme slice 1.** It checks `.dialog-workflow-footer` / `--surface-subtle` contrast against the new soft palette.
10. **Owner validation environment.** Compose project `scopedelta-dev-t3-86887fad` on port 3400 and its projects are never used or modified by redesign tasks. Each slice uses its own isolated Compose project.

**Departures — D1–D5 APPROVED by owner 2026-11-05 (recommended options: D1 a, D2 a, D3 a, D4 and D5 as written)**

- **D1. The estimate editor in the pane when less than 720 px fits** (compact laptop: about 704 px with the grid minimum).
  - **(a) Full-width view (recommended).** The estimate editor opens as a full-width in-layout view ("Back to grid") with content capped at 720 px.
    - Consequence: the D-134 design stays exactly as approved. At 1280 px the grid is hidden while editing an estimate, which is no worse than today's modal.
  - **(b) Narrow pane.** The editor squeezes into the pane at about 704 px and reflows.
    - Consequence: the grid stays visible, but D-134's validated control layout changes slightly and needs a new owner retest.
  - **(c) Smaller grid minimum.** The grid minimum drops to about 500 px so 720 fits.
    - Consequence: only about Outline + Title stay readable in the grid.
- **D2. The full-value cell text stays a modal** (it was "into the pane" in v1/v2).
  - **(a) Keep the approved D-135 modal (recommended).**
    - Consequence: it was just retested in the footer pass, it never displaces a pane draft, and there is less scope. One pop-up remains for reading long cell text, which is an established convention.
  - **(b) Move it into the pane or a popover.**
    - Consequence: one pop-up fewer, but more rules (draft displacement) and the newly approved behaviour needs retesting.
- **D3. Discard confirmation for navigation from outside the pane.**
  - **(a) Small modal (recommended).** It uses the same wording and focus rules as today's inline confirmation, which stays unchanged for Cancel inside the pane.
    - Consequence: the grid stays clickable while editing, so a click outside needs a confirmation the user cannot miss.
  - **(b) Inline confirmation in the pane plus a highlighted pane.**
    - Consequence: no modal, but a click in the grid would appear to do nothing until the user notices the pane.
- **D4. Host change for Edit item, estimate, phases, retirement, Change Set, Baseline details and Contributions: modal → pane** (owner-requested, recorded for traceability).
  - Their approved footers, order, spacing, guards and focus rules carry over unchanged.
  - Consequence: the D-134/D-135 owner retests must be repeated in the pane (R2 impact matrix).
- **D5. Item editor width.**
  - Today's modal is 960 px (900 px at ≤1300 px). In the pane it stays 900–960 px when space allows, otherwise it reflows by container query down to about 640 px.
  - Consequence: on narrow screens the item editor stacks fields. Alternative: the D1(a) full-width view for the item editor too, which keeps today's layout everywhere.

**Sequencing.** Start no redesign slice until the owner finishes the current validation script (import-footer retest, then S1.4 onward), or explicitly pauses it. This was already the recommendation in §9 Q1.

## 9. Owner decisions (2026-11-05 evening)

1. **Freeze exception: APPROVED.** D-137 / ADR-075 is a bounded D-096 amendment for this redesign.
   - The owner paused the V0 manual validation (stopped after S1.3; the import-footer retest is open) and wants the full redesign before validation resumes.
   - After the redesign, re-run validation from the impact matrix built in slice 0, starting with the import-footer retest and S1.4.
2. **Release grouping: delegated to the orchestrator.** Decision: deploy at release boundaries R1–R4 (section 7), plus R0 for docs only. Each release is a coherent, tested state with its own rollback image; no live deploy happens mid-release.
3. **Multi-select filters: YES** (owner, 2026-11-05). Excel-style checklists, OR within a column, AND across columns, leaves only, "unassigned" kept; recorded in D-137 / ADR-075 §6 and delivered in slice 11.
4. **D1–D5: APPROVED** (section 8).
5. **D-136 model routing, amended by D-138 on 2026-11-06:** Opus Medium owns design and primary review; Sol High Standard implements constrained approved designs; Astra Medium Standard supplies secondary review. Section 7 defines risk tiers.

Settled, not questions:
- Sentence case: entered values are shown as entered (D-111).
- Profile loss: read-only draft with Discard only.
- Project setup: stays a modal.
- Estimate filter: kept, at the owner's request.
