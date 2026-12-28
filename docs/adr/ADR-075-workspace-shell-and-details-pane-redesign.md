# ADR-075 — Workspace shell and details-pane redesign

Status: Accepted by the owner on 2026-11-05. Decision D-137. A bounded amendment of the D-096
pilot-first freeze for this redesign only. Amended 2026-11-10 by D-150: the app bar shows the
wordmark only; the "by Ullrich Engineering" line described below is removed and the brand group's
accessible name is "ScopeDelta".

- **Design:** Claude Opus 5.5 led the design (D-136). It was written in slice 0 of the UI-redesign
  run from [UI_REDESIGN_PLAN.md](../archive/planning/UI_REDESIGN_PLAN.md) v4 at `main` `46075c3`.
- **Review:** dual design review on 2026-11-05. GPT-6 Astra (xhigh) and Claude Opus 5.5 both
  returned PROCEED WITH CHANGES, and every resolution is applied here. Records:
  comparison,
  Astra review.

## Context

The owner paused the V0 manual validation after S1.3 and asked for a full workspace redesign before
validation resumes. The import-footer retest is still open. The accepted round-3 mocks replace the
header-and-modal workspace with an app bar, menus, a toolbar and a docked details pane:

- `docs/archive/planning/ui-redesign/r3-mock-light.png`
- `docs/archive/planning/ui-redesign/r3-mock-dark.png`

The owner approved, on 2026-11-05:

- the freeze exception (this record);
- the plan's departures D1–D5 with the recommended options;
- deployment in releases R1–R4 chosen by the orchestrator;
- multi-select Excel-style filters, the answer to plan §9 question 3;
- the Estimate filter;
- D-136 model routing for the run.

The main risk is not visual. Today every editor is a native modal, and the modal's inertness
protects the draft. A docked pane leaves the grid usable, so one editor-session owner with an
explicit guard must exist before any editor moves (decision 4).

Inventories and reviews of the plan are in `reports/delivery/2026-11-05/ui-redesign/`:

- `result-A.md`: details pane and editing;
- `result-B.md`: shell and other tabs;
- `review-astra.md` and `review-comparison.md`: the plan reviews.

## Decision

### 1. Scope and precedence of the freeze amendment

D-137 amends D-096 for exactly:

1. plan §2–§5: the shell, page targets, pop-up dispositions, details-pane contract, and the
   shell, grid and filter presentation;
2. plan §8: the preservation list and the approved departures D1–D5;
3. plan §9: the owner decisions, with question 3 answered "yes" (decision 6 below);
4. the Estimate filter (decision 7).

Nothing else is authorised:

- **No product-layer change.** D-137 adds no schema, migration, HTTP API, calculation, storage,
  permission, export-format or report-format change.
- **Exports.** Export launcher labels change (Export ▾). Export file names, file content and export
  notice wording stay.
- **Fixed pages and wording.** The customer report page stays the fixed light print page of
  ADR-055. "Snapshot #n" wording stays. Estimate and Validation stay separate columns.
- **Domain change.** The only domain change is the pure TypeScript filter logic in
  `src/domain/workspace/project-view.ts` (decisions 6 and 7).

**Precedence:** this ADR wins over plan §2–§5. The plan applies where this ADR is silent. The
approved written plan overrides the mocks where they differ:

- the incomplete-totals bar cannot be dismissed;
- the status bar makes no "up to date" claim;
- the grid header is "Outline", not "#";
- effort amounts are shown separately, with no "Buffer +10%" tile and no quoted "+10%";
- there is no Name funnel;
- the pane is full height;
- there is no Ctrl+F hint.

### 2. Shell and tabs (normative summary of plan §2, §3 and §5)

- **Frame, every tab:**
  - app bar: wordmark, project switcher, mode menu, Help (?), Settings (gear), avatar;
  - tabs **Scope · Estimates · Baselines · Plan** (previously Daily View · Calculation Review ·
    Baselines & Delta · Plan);
  - message stack;
  - content column: toolbar, summary bar, grid;
  - details pane: full height, from below the tabs to the status bar;
  - status bar.
  - **Clarification 2026-11-06 (D-137, coordinator decision after the slice-5 dual review):** content
    order is message stack, summary bar, grid card (toolbar + grid), as in the r3 mock. The list above
    names the parts, not their order. DOM, reading and focus order follow the visual order.
- **Headings and anchors:** every tab keeps an sr-only `h1`. The tour anchor `practice-scope` moves
  to the grid region.
- **Menus:**
  - **Help:** Guided tour, Field help on/off, About.
  - **Settings:** Theme (System default / Light / Dark), Download backup.
  - **Avatar:** Your name.
  - **Project switcher:** Show hidden projects, Visibility history (View and Edit), and in Edit only
    New project…, Import project…, Refresh from file…, Hide/Unhide.
  - **Export ▾:** read-only exports only.
    - Scope: Project file (.json).
    - Estimates: adds Visible rows (.csv).
    - Baselines: Open customer report ↗ (new tab), Download comparison report (.md), Download
      resource CSV.
- **Toolbar Edit commands:**
  - **Add ▾:** Group or Work package, either under the selection or at top level. "Top level" means
    directly under the single root group, or creating the root when none exists (MULTIPLE_ROOTS
    rule).
  - **Phases** and **Project setup**.
  - **Empty project in Edit:** its empty state offers Add group / Add work package and New
    project / Import project.
- **Mode menu:** "Viewing ▾ / Editing".
  - Its accessible name contains its visible label and states the action. This keeps the D-123
    label-in-name fix (WCAG 2.5.3).
  - It is disabled, with a visible reason, in Baselines, in Plan and for archived projects.
- **Amber bar:** "Editing as <name> · Change Set <code> · Change".
  - It replaces the header Editing chip and stays visible while Edit is active, also when the pane
    is closed.
  - Until slice 8 it hosts today's working Change Set select. From slice 8, **Change** opens the
    Change Set chooser in the pane.
- **Status bar:**
  - Content: rows · scope · Snapshot #n ("Refreshing…" while fetching) · Hidden/Archived · mode ·
    version.
  - Baselines shows: n baselines · #a→#b · metric · editing paused.
  - Plan shows: n phases · m not scheduled.
  - It never claims "up to date".
- **Notices:**
  - The message stack carries save, refresh, export and import notices, and editing-freshness
    notices with Retry.
  - While totals are partial, a non-dismissible "Totals are incomplete … Show missing" bar shows,
    in addition to the summary tiles' retained "partial" labels.
  - Edit paused is an info bar.
- **Retained modals:**
  - Your name, About, Download backup, Guided tour start, Hide project confirm, Purge confirm,
    Create baseline, New project, Import project, Refresh from file;
  - Project setup, with its rename/retire confirmations;
  - the full-value cell dialog (D2) and the guard confirmation (decision 4.6).

  Native file, date and select pickers stay. Popovers: FTE demand, field help, filter checklists,
  tour overlay.
- **Theme:**
  - The soft light palette is a token value swap plus new tokens. System default stays.
  - Text keeps 4.5:1 contrast and controls 3:1. Starting values: muted text about `#526175`, control
    borders about `#66758a`.
  - The D-135 footer surface (`.dialog-workflow-footer`, `--surface-subtle`) is rechecked against
    the new palette.
- **Grid:**
  - Keep the "Outline" header. Units go in the header ("Expected (h)").
  - Rows: a tree with chevrons, folder/file icons and indent guides, plus a selection bar and an
    attention stripe.
  - Unassigned shows a muted "—" with sr text "Unassigned".
  - Unestimated leaves show Estimate **None**, which fixes today's wrong "Direct".
  - User-entered values (discipline, status) are shown exactly as entered (D-111). D-092 column
    resizing stays.
  - Invariant 20: the attention stripe, the selection bar and any coverage bar only repeat
    information already shown as text.
- **Effort in the pane:**
  - Expected, Contingency, Commercial buffer and Quoted stay separate with exact precision
    (invariant 17).
  - No difference is labelled "buffer". The summary bar shows hours only.
- **Baselines tab:**
  - The baseline library is a collapsible section, open when fewer than two baselines exist.
  - The comparison sub-tabs (Summary, Work packages, Components, Phases, Resources, Change Sets)
    keep their own controls.
  - Baseline details (including exact revision membership) and the Contributions ledger open in the
    pane. An open Contributions pane is bound to project + A + B + metric + selection; a change to
    any of them clears it.
- **Plan:** no details pane; the Details toggle is not rendered.

### 3. Details pane: states, showing, closing, sizing (normative)

1. **Open.** A click on a work package or group, Enter on a row, or a calculation cell (opens on
   Calculation). Arrow keys only move grid focus.
2. **Close.** ×, the Details toggle, or Escape while only viewing and only when focus is inside the
   pane (decision 5 order).
3. **Landmark.** The pane is a labelled non-modal region "Details" and never traps focus. **F6**
   cycles: app bar → tabs → message stack (including the amber bar's Change) → toolbar → grid →
   pane → status bar.
4. **States.**

   | State | Shows |
   |---|---|
   | Closed | Grid at full width; the selection is kept |
   | Open without selection | "Select an item…" |
   | Loading | Busy text with `aria-busy` |
   | Error | Message, Retry and Close |
   | Unavailable | The viewed target was removed or retired by another save; text says so, with Close |
   | Viewing | Item/group details, Baseline details, Contributions |
   | Change Set chooser | Select or create a Change Set |
   | Editing | One editor activity (decision 4) |
   | Unknown outcome | Decision 4.8 |
   | Read-only after profile loss | Decision 4.9 |

   Any state can be presented as the full-width view (item 9).
5. **Transitions.**
   - **Default and reload.** `open` defaults to true on first use and is restored on reload.
     An address with an item opens its Details pane without writing the saved `open` preference
     ([workspace address, #765](../07_UI_UX_SPEC.md#workspace-address-765)).
   - **Details toggle.**
     - Open → Closed keeps the selection. Closing an editor this way is guarded (decision 4.3).
     - Closed → Open shows the selected item's details, or "Open without selection".
   - **Row selection.** Selecting a row while viewing shows that row. While editing, it is guarded.
   - **Project switch** (guarded):
     - `open` is unchanged;
     - the pane shows the new project's in-session selection if it has one, otherwise "Open without
       selection";
     - editors never carry across projects.
   - **Tabs.**
     - Scope ↔ Estimates keeps the pane and the editor.
     - Baselines shows only Baseline details or Contributions; leaving an item editor for Baselines
       is guarded.
     - Plan renders no pane and leaves `open` unchanged.
   - **Filters and search.**
     - They never close the pane or the editor, and they are not guarded.
     - A selected row hidden by the filters stays shown in the pane with the note "Hidden by current
       filters".
   - **Change Set chooser.**
     - An edit action without a selected Change Set, or the amber bar's **Change**, opens the
       chooser.
     - Selecting or creating a Change Set resumes the initiating action after the existing
       eligibility and freshness checks.
     - Cancel returns to the prior pane state, and focus goes back to the launching control.
     - In an empty project, creating a Change Set returns to the empty state with the Add actions
       enabled.
6. **Activity widths.** These are starting values. Slice 7 confirms them by content audit and
   records them in `07_UI_UX_SPEC.md`.

   | Activity | Default | Minimum |
   |---|---|---|
   | Viewing (item/group details, Baseline details) | 560 px | 400 px |
   | Estimate editor, preview, conflicts | content capped at **720 px** (D-134) + pane padding | 720 px content + padding (D1) |
   | Wide: item, phase, retirement, Change Set editors; Contributions | 900–960 px when space allows | about 640 px by container query (D5) |

   The grid keeps a minimum width. Its starting value is about 520 px, and slice 7 records the exact
   value.
7. **Auto-widen.** Entering an activity widens the pane once to that activity's width (saved or
   default). A manual resize wins. Leaving the activity restores the viewing width.
8. **Persistence and splitter.**
   - **Storage.** Key `scopedelta.detailsPane.layout.v1` holds `{viewWidth, estimateWidth,
     wideWidth, open}` in `localStorage`.
   - **Writes.**
     - Any deliberate pointer drag or splitter keyboard resize writes the width of the current
       activity.
     - `open` is written only by the Details toggle or ×.
     - Clamping is never persisted. The key holds no drafts, entity IDs or project data.
   - **Clamping.** When applied, each width is clamped to [activity minimum, window width − grid
     minimum].
     - The estimate width never goes below 720 px plus padding. When that does not fit, the D1
       full-width view applies.
     - If storage is unavailable or corrupt, the defaults apply without an error.
   - **Splitter control.**
     - `role="separator"` with `aria-orientation="vertical"`, `aria-valuenow`, `aria-valuemin` and
       `aria-valuemax`, named "Resize details pane", with its own Tab stop.
     - Left/Right move 16 px and Shift+Left/Right 64 px. Home/End jump to the minimum/maximum.
     - **Enter or double-click** restores the current activity's saved preferred width, clamped to
       the available space, or its default when none is saved. This does not write to storage.
     - Drag uses pointer capture and is throttled with `requestAnimationFrame`, protecting D-092's
       ResizeObserver work on 3,000-row grids.
9. **Compact 1280×720.**
   - About 1232 px is available. Below the grid minimum, only Outline + Title stay sticky,
     temporarily, and saved column widths are kept.
   - Pane forms reflow by container query, not viewport breakpoints. Fields, resource rows and
     conflict comparisons stack below about 640 px.
   - The pane spans full height, so the estimate editor gets about 600 px including its fixed
     footer.
   - **D1:** when 720 px of estimate content plus padding does not fit beside the grid minimum, the
     estimate editor opens as a full-width in-layout view with "Back to grid". The content stays
     capped at 720 px and the D-134 layout is unchanged.
   - When even an activity's minimum does not fit, the pane becomes the same full-width view.
     "Back to grid" is guarded when an editor holds unsaved work (decision 4.3).
   - **Amendments 2026-11-06 (slice 7, accepted by the coordinator after the slice-7 dual review):**
     - **(a) Pinned-column collapse.** Outline and title stay pinned only while they leave at least 160 px
       of the grid to scroll through. Below that (for example enlarged saved widths beside the pane) only
       Outline stays pinned, and if even that does not leave 160 px, nothing is pinned. Saved column widths
       (D-092) are never changed.
     - **(b) Restored open on a narrow window.** A pane restored open is not presented as the full-width
       view on a window below both minima until the user opens an item (row, calculation cell) or the
       Details toggle; until then the grid stays visible and the toggle shows not pressed.
     - **(c) Interim compact-laptop Edit layout (R2 only).** At 1280×720 in Edit with the pane open, the
       amber bar, the grid toolbar and the filter row may wrap until slice 8 (amber bar "Change Set <code> ·
       Change") and slice 11 (Filters ▾) replace them. Accepted for release R2 only; the grid keeps at least
       120 px of body and three visible rows.
   - **Amendment 2026-11-06 (slice 9, coordinator decision after the slice-9 dual review):**
     - **(d) Compact shell at small window sizes.** The compact rules apply only below 900 px window width or at
       ≤ 560 px window height. Below 900 px the app bar stays one 56 px row: the wordmark keeps its text, size and
       colours; the "by Ullrich Engineering" attribution line is hidden (the brand group's accessible name keeps it;
       line and name removed by D-150 on 2026-11-10);
       the project switcher keeps at least 120 px, its project code is visually hidden and, below 720 px, so are its
       Hidden/Archived tags (both stay in its accessible name, and Hidden/Archived show in the status bar); the
       disabled-mode reason wraps beside the mode button. Below 640 px, where one row no longer fits, the status group
       takes a second row with the reason under the mode button, and the tabs tighten (the tab row scrolls sideways as a
       last resort). At ≤ 560 px height the tabs (32 px), the amber bar and the status bar (18 px) are slimmer. Reason:
       a usable details-pane editor body at 640×360 (1280×720 at 200 % zoom), where the wrapped two-row app bar left the
       estimate editor 42 px of body; with the compact shell it has 124 px, enough for a label with its field and the
       whole preview totals strip. The pane's own D-135 structure is unchanged (fixed header and footer, scrolling body;
       on short windows a compact one-line header and a note-beside-actions footer). The shell (app bar, tabs, amber bar,
       status bar) is pixel-identical to the previous release at 1280×720 and 1440×900 (screenshot hashes and geometry
       checked; `compact-shell.spec.ts`).
   - **Amendment 2026-11-06 (slice 12, UI lead decision, recorded in the slice record):**
     - **(e) Short windows keep grid rows.** At ≤ 560 px window height (640×360 = 1280×720 at 200 % zoom) the
       message stack, summary bar, toolbar and grid heading filled the height, so Scope and Estimates showed no grid
       row without an open pane. There the Scope/Estimates summary becomes one compact line (label beside value; the
       coverage bar, which only repeats the percentage and "n of m", is hidden) and the content column scrolls
       vertically while the grid keeps its heading plus at least three 38 px rows. Keyboard focus entering the grid
       scrolls the whole grid into view (no focused row below the fold, WCAG 2.4.11); pointer clicks never move the
       content. Windows taller than 560 px are unchanged. Alternative considered: the compact summary alone (no
       column scrolling) left about one row at 640×360 because the toolbar wraps to two rows at 640 px; hiding the
       summary or toolbar would remove controls. `grid-restyle.spec.ts`.
       Slice 13a extends the same rules to window widths below 640 px (phones), where the wrapped Estimates toolbar
       and note left one grid row at 320×640; 640 px and wider windows taller than 560 px are unchanged.
       The R3 release review (2026-11-06) noted that the rule also matches the Baselines card. Kept deliberately (UI lead
       decision): in such windows the Baselines column scrolls once and its card grows to its content. With 13b's inner
       scroll the comparison had a 55 px (640×360) to 100 px (320×640) window under the summary and toolbar. Windows
       taller than 560 px and at least 640 px wide keep 13b's in-card scrolling. `baselines-pane.spec.ts`.
10. **Footer in the pane (D-135).**
    - Every pane activity has a non-scrolling header and footer and a scrolling body.
    - Action order: Preview/Validate → Cancel (Close for inspection) → Save/Confirm, with 9px gaps.
      Each action appears once.
    - External submit buttons keep their `form` link, so native validation and Enter work.
    - Supporting row, warning, conflict and pagination actions stay next to their content.
    - Viewing footer: Close, then in Edit: Edit item · Edit/Create estimate (work packages only) ·
      Retire item.
    - With no Change Set selected, an edit action first opens the chooser (item 5). Eligibility and
      freshness gates are unchanged.

### 4. Editor session, guard and pending saves (normative)

1. **One editor at a time.**
   - The session holds: the stable IDs, captured base revisions, the captured Change Set, the
     draft, the preview fingerprint, the request ID and the actor that started it.
   - The session and each save attempt are bound to that actor. A changed display name produces a
     new actor key (D-097) and counts as a profile change.
   - The session outlives pane tab changes, resizes and Scope ↔ Estimates switches.
2. **Captured state.**
   - Background refresh never changes the captured base.
   - A removed target shows an unavailable/conflict state and keeps the proposal.
   - A missing, closed or ineligible Change Set shows a visible blocker. Nothing is silently
     reassigned.
   - Existing preview-before-save, 409 three-way recovery, D-089 and D-133/D-134 rules are
     unchanged.
3. **Guard paths.** The guard runs on every path that leaves or replaces the editor:
   - in the pane: row change, pane tab change, pane close or Details toggle, "Back to grid", and
     pane footer actions that replace the current editor;
   - toolbar commands: Add ▾ (Group, Work package), Phases, Project setup (a guarded modal write,
     like Refresh from file);
   - empty-state and bar actions: the empty-state Add and New actions, "Show missing";
   - the Viewing switch;
   - project switch, New project, Import project, Refresh from file, starting or resuming the
     guided tour;
   - entering Plan or Baselines;
   - explicit Refresh;
   - the amber bar's **Change** (Change Set);
   - page unload (`beforeunload` stays).

   Not guarded: Scope ↔ Estimates (it keeps the editor) and filter or search changes. Half-typed
   numeric text counts as unsaved.
4. **Choices for a dirty draft.**
   - The guard offers **Keep editing** or **Discard and continue**, and it never saves on
     navigation.
   - Keep editing leaves the requested transition undone and returns focus to the editor.
   - Pending operations and unknown outcomes follow items 7 and 8, not these choices.
5. **Inside the pane** (Cancel, ×, Escape): today's inline discard confirmation, unchanged. The
   other editor parts are inert, and Keep editing restores focus.
6. **From outside the pane** (row, tab, menu, project, toolbar, bar actions): a small modal with the
   same wording and behaviour (D3). Keep editing returns focus to the editor.
7. **Pending operations.**
   - While a save, preview or reload runs, transitions that change the target are blocked with a
     visible busy reason. A blocked control is never silently ignored.
   - Resizing, scrolling and reading stay available.
8. **Unknown save outcome.** A save whose response was lost is not a dirty draft. The editor and the
   guard offer:
   - **Retry save**: the primary action, with the same command, Change Set, request ID and actor;
   - **Reload and check**;
   - **Leave without checking**: it warns that leaving cannot undo a save that may already have
     happened, then continues with the requested transition and drops the local draft. This is
     safe because the request ID keeps the server outcome deterministic, and it gives a way out
     when the server is unreachable;
   - **dismissing the prompt**, which keeps the user in the editor.
9. **Profile lost or changed.**
   - Edit ends at once, and nothing is replayed under another actor (D-097, D-100).
   - A draft with no pending or unknown save stays visible read-only and copyable, with Discard
     only.
   - During a pending or unknown save, only **Reload and check** and **Leave without checking**
     remain.
   - A late completion is reported in the message stack and never re-activates Edit.
10. **After save:**
    - The editor returns to the saved item's details tab. The pane and Edit stay active, and
      "Saved." appears in the message stack (ADR-048).
    - A new item opens on Overview.
    - A phase save returns to the phase list.
    - A retirement selects the nearest surviving ancestor. For a top-level item, the selection
      clears and focus follows decision 5.3.
11. **Amendment 2026-11-06 (slice 8, accepted by the coordinator after the slice-8 dual review):**
    - **Pane bar over an editor.** A pane editor has no × of its own. The pane's × and **Back to grid**
      are inside the pane, so they make the editor's close request (the inline confirmation of item
      5); after a discard × also closes the pane and Back to grid leaves the full-width view. While a
      save runs they, and Escape, go through the guard ("Wait for the current operation"), never
      silently ignored.
    - **Escape on the inline confirmation** means Keep editing (the innermost layer, decision 5.4);
      focus returns to where it was in the editor. The guided tour's Escape never pre-empts this
      confirmation or the guard dialog.
    - **Focus after save** goes to the active details tab of the saved item.
    - **Launcher focus.** Cancel (and a chooser choice) returns focus to the launching control even
      over automatic focus rescues; an editor that replaces its parent editor (phase list → phase
      editor) keeps the parent's launcher; a launcher that is only disabled while editing
      information refreshes after a save is waited for (about five seconds), and the wait ends as
      soon as the user presses a key or the pointer.
    - **Late completions** never move the selection, the pane or the working Change Set. A save from
      another project is reported as "Saved in <project name>."; a Change Set created after its
      chooser session was replaced only refreshes and reports. The same applies to a creation abandoned in
      its New Change Set: leaving a read-only New Change Set (Leave without checking or Discard changes after a
      profile change) ends the chooser session, and a creation whose New Change Set was closed in any way only
      refreshes and reports when it finishes (R2 review, 2026-11-06). Cancel on a New Change Set without a
      pending creation still returns to the chooser.
    - **Pane visibility.** Every session end restores the pane's visibility from before the session,
      whichever path ended it; a save keeps the pane open on the saved item. "Before" means both whether the
      pane was open and whether it was presented: a pane that was closed closes again; a pane that was open
      but not presented (restored open on a narrow window, amendment b) leaves the full-width view with "Back
      to grid" semantics and is still open (docked) once the window is wide again (R2 review, 2026-11-06).
    - **Guarded close.** The pane's ×, "Back to grid" or Escape requested while a save or preview runs waits
      in the guard dialog; its Continue (or Discard and continue) applies that requested transition once the
      session has ended: × closes the pane and stores it closed, "Back to grid" leaves the full-width view
      without writing storage, and focus returns as for Cancel or close (R2 review, 2026-11-06). A guarded
      Escape on the phase editor is its Cancel and so returns to the phase list (item 12).
12. **Amendment 2026-11-06 (slice 10, accepted by the coordinator after the slice-10 dual review; recorded in the
    R2 fixes slice):**
    - **Phase editor Cancel and Escape** return to the phase list like a save, with focus on the launching Edit
      action (or Add phase for a new phase). A read-only draft only discards.
    - **Phase list footer:** Close → Add phase (D-135 order; Close is the list's cancel action).
    - **Retirement review entry** focuses its warning.
    - **Retirement preview loading:** Cancel is disabled while the preview loads; Escape and the pane's × go
      through the busy guard ("Wait for the current operation").
    - **Retirement conflict** clears the acknowledgement immediately; it must be given again for the renewed
      preview.
    - **Retirement action label** stays "Confirm retirement".
13. **Amendment 2026-11-06 (slice 11 integration, R3 follow-ups from the slice 10b review; accepted by the
    coordinator with the slice 11 integration dual review,
    comparison).** It refines item 11
    ("Pane visibility", "Guarded close"):
    - **Close queued behind a successful save.** The pane's × or **Back to grid** requested while a save runs waits in
      the guard as before. If that save then **succeeds**, the requested transition still applies once, after the save
      ended the editor, without a Continue: × closes the pane and stores it closed, Back to grid leaves the full-width
      view without writing storage. It replaces the save's own pane navigation (the Calculation tab after an estimate
      save, the phase list after a phase save, the saved item's details); **Saved.** is still shown. Focus returns as
      for close: the selected row, then the Details toggle, then Search. A refused save keeps item 11's behaviour.
    - **Selection on that path.** A queued close after a new-item save keeps the previous selection (the user asked to
      close, not to open the new item). After a retirement the nearest surviving ancestor is selected (a top-level
      retirement clears the selection) and the close returns focus to the ancestor's row, as the save itself would.
    - **Escape queued behind a successful save** adds nothing: Escape is the editor's Cancel, and the save already left
      the editor with its own return (for example the Calculation tab with focus on it).
    - **Focus return waits for a modal dialog.** While the ended guard dialog (or any modal dialog) is still open,
      the page is inert; the focus return waits for it to close (bounded by its existing wait), so focus never falls
      to the page.
    - **Guided tour.** Steps that complete when their result is already shown (`staffing-details`,
      `staffing-inspect`) also require that the details pane shows the practice item (Control logic). A step reached
      with the tour's **Back** whose result is already shown does not complete by itself (so Back stays usable and no
      save is replayed); it shows "This step is already done. Choose Next to continue." (also announced) and a
      **Next** button.
    - **Phone widths (below 640 px window width).** The status bar items, the amber bar's Change Set part (on its own
      line under "Editing as …", without the "·" separator), the message stack (the pinned warning and the other
      messages stack, each full width) and message-bar actions wrap instead of widening the page or breaking words;
      the grid toolbar's Edit tools wrap inside the toolbar. 640 px and wider are unchanged.

### 5. Focus and keyboard (normative)

**Amendment (#123).** The treegrid uses rows first, then cells, with one body Tab stop.
Right expands a collapsed group; on an expanded group or leaf it enters the first cell.
In cell mode Left/Right move between cells, Up/Down keep the column, Home/End reach the
first/last cell, and Escape or Left on the first cell returns to the row. Ctrl+Home/End
reach the first/last row; PageUp/Down move by fully visible rows in either mode.
Enter activates the cell (title opens details, review opens Calculation, truncated value
opens its dialog and restores cell focus); otherwise it opens details. Space selects and
opens with focus staying in the grid. Movement never selects. Tab/F6 restore the last row
or cell, falling back to the first row when its row disappears; pointer focus in a row
restores row mode. In-row buttons are outside the Tab order; the expand chevron is hidden
from assistive technology because the row states its expanded state. Header stops
(filter group, help and resizer group, §5.7/D-092) are unchanged.

The cursor row stays mounted during virtual scrolling: wheel scrolling preserves DOM focus
without scrolling back. Tab/F6 restore the last row or cell. The cursor stores the column id;
if a Scope/Estimates or review-profile change removes that column, re-entry uses the same row
in row mode. If the row itself is gone (for example, after filtering or collapse), use the first row.
Pointer focus on any row descendant (including a cell or button, also after a drag) always
returns to row mode. Keyboard targets stay below the sticky heading and unpinned cells are
revealed beside the pinned columns.
Shift-modified grid keys are not handled.

1. **Editor entry.** Entering an editor focuses its first meaningful field. Error focus uses an
   explicit editor root; today it relies on a form or dialog ancestor.
2. **Opening from the grid.** Enter on a row moves focus to the active pane tab. A pointer click
   keeps focus in the grid.
3. **Focus return.** Cancel or close returns focus to the launching pane action or row. The
   fallbacks are the Details toggle, then Search. This covers virtualised or removed rows and
   launchers opened from menus. A pending return, including the guard's fallback after a continued
   transition, never moves focus after the user pressed a key or the pointer (#566, 2026-11-28).
4. **Escape order.** Field help → open menu or confirmation → editor cancel request → pane close.
   - Each Escape handles only the innermost layer.
   - The pane closes only when focus is inside it.
   - There is no page-wide Escape handler.
5. **Retained modals.**
   - They keep native focus confinement.
   - They restore focus to their trigger, or to the menu's trigger when opened from a menu.
   - Escape in Your name and Create baseline still discards typed text (owner decision
     2026-11-04).
6. **Menus and switcher.** Menus follow the WAI-ARIA menu-button pattern. The project switcher is a
   listbox with type-ahead.
   - **Amendment 2026-11-05 (slice 3, approved by the coordinator after the slice-3 dual review):**
     the app-bar menus (mode, Help, Settings, avatar) are disclosure buttons (`aria-expanded`,
     `aria-controls`) with a labelled group of native buttons and radios, not ARIA `menu`/`menuitem`
     roles. Keyboard behaviour stays menu-button-like: opening focuses the first item, ↑/↓ wrap,
     Home/End, Escape closes first and returns focus to the trigger, Tab out closes. Reasons: the
     guided tour resolves its targets by role (button, tab, heading, status, label) without menuitem
     support, and native buttons and radios give simpler assistive-technology semantics. The mode
     items are `aria-pressed` buttons, not radios, so arrow keys never switch the mode (a guarded
     transition) by accident. The disabled mode menu shows its reason as visible text beside the
     natively disabled trigger (also its accessible description), because a disabled trigger cannot
     open. The project switcher (slice 4) keeps the listbox requirement.
   - **Extension 2026-11-06 (slice 5, approved by the coordinator after the slice-5 dual review):** the
     same disclosure pattern (shared `AppMenu`) applies to every menu button outside the app bar, today
     the grid toolbar's **Export ▾** and **Add ▾**: native buttons in a labelled group, no ARIA
     `menu`/`menuitem` roles, the same keyboard behaviour. A disabled item stays visible with its
     reason as text (for example "Work package at top level · Create a root group first") and is skipped
     by ↑/↓.
7. **Filters.**
   - Header funnels share one roving Tab stop in the header row, and Alt+↓ opens a funnel.
   - Header "?" help shows on hover or focus. It stays in the keyboard order in the same header row,
     next to the funnel and resizer.
   - Header help is always visible on devices without hover, and Field help off removes it entirely
     (ADR-047).
   - **#124 amendment (2026-11-13, Opus design):** header help is 24×24 px,
     passing by size. Normal filtered headers keep their gaps; below 104 px they use
     zero left padding, no gap and 8 px right padding: 24 help + 24 funnel + 8 strip
     fits the 56 px minimum. Targets, including neighbouring strips, never overlap.
     The header remains 38 px; no spacing claim is made (dual-review design amendment).
     Column resizers keep their 8 px strips under WCAG 2.5.8's Equivalent exception:
     Scope and Estimates provide a Column widths toolbar button (Columns3) opening a
     native modal, with one row per visible column. When no grid is shown the trigger
     stays visible and focusable with `aria-disabled="true"`, title and accessible
     description "No columns to size"; activation does nothing. Grid loss, including
     refetch, closes the dialog and clears its open request so it cannot reopen later. Narrower/Wider step by 16 px,
     Fit uses the separator's fit function, and Reset all widths restores defaults.
     Changes apply immediately, persist through the existing D-092 keys and announce
     the new width politely. At 56/800 px the bound button stays focusable with
     `aria-disabled` and a Minimum width / Maximum width title and description.
     Close or Escape restores focus to the trigger. Existing separator keys stay.
     The pane bar adds 26×26 Narrow details pane (ChevronsRight) and Widen details
     pane (ChevronsLeft) buttons before Close. They call the same resize function,
     step by 64 px and persist the activity width. At bounds they stay focusable
     with `aria-disabled` and Minimum width for this activity / Maximum width as
     title and description. Both hide in full-width view; F6 regions stay unchanged.
8. **New shortcuts.** F6 and Alt+↓ are the only ones. They follow established platform and
   WAI-ARIA conventions.

### 6. Multi-select filters (owner decision 2026-11-05)

- **Where filters live.**
  - Filters are client-side view state, held per project in memory by `workspace-screen.tsx`. They
    are not persisted, put in the URL or sent to the server.
  - `deriveWorkspace` in `src/domain/workspace/project-view.ts` evaluates them in the browser over
    the already loaded `ScopeWorkspace`. No route handler, service or API contract receives
    filters.
  - The change is therefore the `WorkspaceFilters` TypeScript shape and its matching function. There
    is no HTTP or schema change.
- **Surfaces.**
  - Filters exist on **Scope and Estimates** only. **Filters ▾** lists every shared filter on both
    tabs, so Estimates keeps full filter access although its columns differ.
  - Header funnels are shortcuts to the same checklists. They sit on Discipline, Machine, Resources,
    Phases, Features, Status, Validation and Estimate, wherever the column is shown.
  - Baselines keeps its own comparison controls, and Plan keeps its Refresh-only toolbar.
- **Shape.**
  - `search` stays a string.
  - Each column filter becomes a set of selected tokens (`readonly string[]`): machine, feature,
    discipline, resource, phase, status, validation and the new estimate.
  - **An empty array means "not filtered".** A domain test pins this.
- **Tokens.**
  - The six assignment and classification filters (machine, feature, discipline, resource, phase,
    status) keep `value:<id>` and the `unassigned` token.
  - Validation keeps `ready`, `missing` and `warnings`. Estimate adds `none` and `direct`. Neither
    offers `unassigned`.
- **Semantics.**
  - Within a column the selected tokens are ORed. A work package matches a column when any of its
    values is selected, or when `unassigned` is selected and it has no value.
  - Columns are ANDed with each other, with search and with the Estimates calculator profile.
  - A one-token selection behaves exactly like today's single-value filter, so the single-value
    behaviour is subsumed.
  - Filters match leaf work packages only. Groups appear as ancestors of matches, as today, and are
    never matched on their own values. Group rollups and filtered totals keep today's rules.
- **UI (Excel-style checklist).**
  - Each checklist has (Select all), every offered value, and Apply/Cancel.
  - The offered values come from all active leaves of the project, plus used retired choices
    (D-113), and "Unassigned" for the six filters above. They do not cascade from the other filters.
  - Every value checked means "not filtered" and is stored as the empty array, so a newly appearing
    value is not hidden.
  - Apply is disabled while nothing is checked.
  - A selected token that is no longer offered, for example after a refresh, stays visible as a
    removable chip.
- **Chips.**
  - Chips show the column and its selected values ("Discipline: Software, Mechanical") and stay
    editable and removable.
  - "Reset filters" becomes **Clear all**.
- **Phases.** The Phases filter is labelled "Phase (allocations or resources)". The Phases cell is
  unchanged.
- **Exports.** Visible rows (.csv) still exports exactly the rows visible under the current filters.
- **Tests.** Existing single-value domain tests stay valid. They gain multi-value, empty-array and
  Estimate cases.

### 7. Estimate filter

- **Values.** The filter is a column checklist with two values:
  - **None:** a leaf work package without an active estimate.
  - **Direct:** a leaf work package with any stored estimate, whatever its calculator, including
    Legacy PSP. Every V0 estimate is a direct leaf estimate (D-008). Field help says so.
- **Rolled-up** is a group display, not a filter value.
- **Overlap.** None overlaps Validation "No estimate" today. The filter is kept at the owner's
  request because more estimation methods are expected.
- **Grid cell.** The Estimate cell shows None for unestimated leaves (decision 2).

### 8. Preserved without change (plan §8)

The redesign changes only the host or launcher of these approved behaviours, never the behaviours
themselves:

- **D-135 fixed footers:** order, 9px gaps, each action once, `form`-linked submits.
- **D-134 estimate editor:** 720 px cap with its control widths, help and error columns.
- **D-133 entry and precision:**
  - commercial buffer entered as a percentage (3+2 digits, fixed % suffix) and stored as a decimal
    rate;
  - numeric character filtering, "." decimals and field-specific limits (4800 minutes stays
    valid);
  - two-decimal ordinary inputs and durations without rounding existing values, six-decimal
    allocations, and read-only hours with at least two decimals.
- **Import:** readiness explanations, warning highlighting, Review warnings and acknowledgements.
  The import dialog is not touched while the owner's import-footer retest is pending.
- **Guards and accessibility:** keyboard access, focus restoration, native validation, busy and
  conflict guards, discard confirmation.
- **Other approved features:** D-111 glossary, D-099 field help, the D-077 tour, D-092 column
  resizing.
- **Product rules:** AGENTS.md invariants, the write protocol and the baseline protocol.
- **Tests:** `tests/e2e/dialog-footer-check.ts` stays for the retained modals. Slices 7–10 add an
  equivalent pane-footer check: footer fixed while the body scrolls, buttons visible, no horizontal
  overflow, at 1920 light and 1280 dark.

### 9. Delivery

- **Routing and slices:** D-136 routing. Slices 0–14 run as in plan §7 and deploy at release
  boundaries:
  - R0: this record, docs only;
  - R1: shell, slices 1–6;
  - R2: pane, slices 7–10;
  - R3: grid and filters, slices 11–12;
  - R4: other tabs and guides, slices 13a–14.
- **Slice 6 ships in R1.** It extracts the editor session and guard while the editors are still
  modal. Users see no change, because the modal blocks the guarded paths. Shipping it early lowers
  the R2 risk, and its guard behaviour becomes visible from R2.
- **Per slice:** each slice updates its own tests, tour steps, field help and guide text, runs the
  full M7 gate and gets dual review.
- **Owner retests and validation:** they resume after R4 (plan §9.1), starting with the
  import-footer retest and S1.4, in the order of the impact matrix
  `reports/delivery/2026-11-05/ui-redesign/validation-impact-matrix.md`.

## Amended decisions

Each amended record carries a dated note pointing here.

| Decision / ADR | Amendment |
|---|---|
| D-026, ADR-008 | Drawer becomes the docked details pane. Daily View → Scope and Calculation Review → Estimates tabs. |
| D-077 / ADR-038 | Tour steps reach controls through menus and the pane. Tour start/resume is a guard path. The `practice-scope` anchor moves to the grid region. |
| D-085 / ADR-042 | Entering Plan with an open editor follows the ADR-075 §4 guard rules. Plan has no details pane. |
| D-091 | About moves to the Help menu; the release/short revision moves to the status bar. |
| D-092 | The Edit indicator becomes the amber bar. Splitter conventions are added; column resizing and the full-value dialog are unchanged (D2). |
| D-097 / ADR-044 | Your name opens from the avatar menu. The dialog is unchanged. |
| D-099 / ADR-047 | The Field help switch moves to the Help menu (same key). Header "?" shows on hover/focus and stays keyboard reachable. |
| D-100 / ADR-048 | Amber bar replaces the Editing chip and hosts the Change Set. Save returns to the details tab. Guarded navigation. |
| D-102 / ADR-049 | Show hidden projects, Visibility history and Hide/Unhide move to the project switcher. Hidden shows as a switcher tag and in the status bar. |
| D-104 / ADR-050 | Export moves to Export ▾. Import project moves to the switcher. |
| D-109 / ADR-055 | The Open customer report link moves to Baselines Export ▾. The report page is unchanged. |
| D-110 / ADR-056 | Refresh from file moves to the switcher (Edit only). The dialog is unchanged. |
| D-111 | New terms (tab names, menus, pane, amber bar) join the glossary. Entered values are shown as entered. |
| D-112 | Operator-guide screenshots are recaptured after R4 (slice 14). |
| D-123 / ADR-064 | The mode menu keeps label-in-name. The axe smoke test covers the new surfaces. ADR-064's "no redesign" limit applies to D-123 only. |
| D-133/D-134 / ADR-073, D-135 / ADR-074 | The 720 px cap and fixed footers carry into the pane (D1, D4). Item editor 900–960 px with container reflow (D5). |

## Consequences

- **Workflow.** The grid stays visible while reading and, at desktop widths, while editing. More
  rules guard the draft (decision 4). The editor session is extracted while editors are still modal
  (slice 6, R1) before any editor moves.
- **Retests.** The D-134 and D-135 owner retests and most manual-validation steps are repeated or
  re-worded after R4, as listed in the impact matrix.
- **Tests and docs.**
  - About 30 of 36 e2e specs change locators or flows.
  - Field-help IDs and domain unit tests stay, and filter tests gain cases.
  - The slice that changes them updates the tour, `07_UI_UX_SPEC.md`, `GUIDED_TOUR.md`,
    `UI_THEME_USER_TEST_GUIDE.md`, the operator guide and the pilot packs.
- **Filters.** Multi-select adds no server or stored-data surface. Filter state is still lost on
  reload, as today.
- **Mixed UI.** Releases deploy as coherent states, so the live app never shows a half-migrated mix
  inside a release.

## Rollback

- **Image rollback.** Every release deploys under D-080/D-093 with a pre-deploy verified backup and
  a retained rollback image. D-137 changes no schema, migration, API or stored data, so rolling
  back to the previous release image restores the previous UI completely without a data restore.
- **Browser storage.** Older images ignore the new `scopedelta.detailsPane.layout.v1` key. Stored
  theme and field-help preferences keep their existing keys.
- **Withdrawal.** If the design itself is withdrawn, a later decision supersedes this ADR. History
  stays.

## Verification

- **Per slice:**
  - the full M7 gate in the slice's isolated Compose project;
  - browser checks at 1440×900 and 1280×720, light and dark, with screenshots in the slice record;
  - dual review: the Claude Opus 5.5 lead and GPT-6 Astra xhigh;
  - axe smoke with no serious or critical violations in both themes.
- **Editor session (slice 6) and pane and editor slices (R2):**
  - guard-path tests for every path in decision 4.3;
  - pane-state transition tests (decision 3.4–3.5), including Change Set chooser outcomes and
    "Hidden by current filters";
  - unknown-outcome tests: retry with the same request ID and actor, Reload and check, Leave
    without checking;
  - combined-state tests: profile loss or change during a pending or unknown save, no replay under
    another actor, and a late completion that does not re-activate Edit;
  - focus, Escape and F6 order tests;
  - splitter pointer and keyboard tests, including Enter/double-click restore without a storage
    write;
  - per-activity width persistence, clamping without a write, and a storage-failure test;
  - the pane-footer check;
  - D-134/D-135 behaviour at 1280×720 with allocations, an override and a conflict, and the footer
    visible.
- **Filters (R3):**
  - domain tests: OR within a column, AND across columns, `unassigned` on the six filters only,
    empty array = unfiltered, single-value parity, the Estimate filter (Legacy PSP counts as
    Direct), and checklist values that do not cascade;
  - stale-token chips;
  - filter parity between Scope and Estimates;
  - keyboard checklist operation.
- **Owner:** after R4, the import-footer retest, the D-133/D-134/D-135 pane retests and the
  validation re-run, in the matrix's resume order. Per-release technical checks are the slices'
  automated and browser evidence.
