# V0 keyboard, mode toggle and editing defaults — design note (T1, D-143 / ADR-078)

**Status:** design for T2/T3 of the walkthrough feedback plan.
Owner decision [D-143 / ADR-078](../adr/ADR-078-walkthrough-keyboard-and-editing-shortcuts.md). Base `7b127ac`.
Opus owns this design (D-136/D-138); Sol implements it as written. A worker that needs a design choice not
settled here stops and asks the orchestrator instead of choosing.

**Out of scope:** schema, migration, calculation or stored-data changes; any API change other than the
additive read-only `projectSequence` field (OW-5); Retire, Phases, Project setup, Import or Refresh hotkeys;
F-010/F-011; Baselines/Plan first load (OW-9).

## 1. Shortcut map (OW-1, OW-4)

### 1.1 Key style: single keys with an off switch

Global launchers use **single character keys** (Gmail/GitHub/Jira style), handled only outside text entry.
Reasons:

- Bare letters are not reserved by Chrome or Edge on Windows. Modifier schemes collide: Ctrl+Shift+letter is
  mostly taken (N, T, B, O, J, I, C, W, Q, M, A, D, R, V, Delete; Edge also E, K, L, S, U, X, Y); Alt+letter opens
  browser menus (Alt+F, Alt+E, Alt+D); Ctrl+Alt+letter is AltGr on German and other European layouts
  (AltGr+Q `@`, AltGr+E `€`, AltGr+M `µ`); Alt+Shift switches the Windows input language when several layouts are
  installed, and Chrome/Edge reserve Alt+Shift+T/I/B/A.
- **WCAG 2.1.4 (Character Key Shortcuts):** single-key shortcuts must be possible to turn off. A browser-local
  **Single-key shortcuts** switch (default **on**) is shown on the shortcuts page (§3). When off, no global
  launcher fires, `?` included, and hints and `aria-keyshortcuts` are omitted. Editor keys (Shift+Enter/Enter),
  F6 and Escape are not character keys and stay on. Store it like the field-help preference
  (`src/features/help/help-preference.ts` pattern; `localStorage` key `scopesigma.shortcuts.v1`, values `on`/`off`,
  read in try/catch, default on when unreadable).
- Match on `event.key` (layout-independent characters: `?` is Shift+ß on German layouts and still arrives as `?`),
  never on `event.code`. Ignore the event when Ctrl, Alt or Meta is held (AltGr arrives as Ctrl+Alt) or
  `event.repeat` is true. For letters, compare `event.key.toLowerCase()` and use `event.shiftKey` alone to pick
  the Shift variant (`g` = no Shift, `G` = Shift+g), so Caps Lock never changes the meaning. `?` is matched as
  `event.key === "?"` regardless of `shiftKey`.

### 1.2 Global launchers (one shared registry)

| Key | Action | Available when (otherwise nothing happens) | Same path as |
|---|---|---|---|
| `?` | Open **Keyboard shortcuts** | Always (subject to §1.3) | Help (?) → Keyboard shortcuts |
| `m` | Mode: Viewing ↔ Editing | Mode control enabled (not loading, not Baselines/Plan, project selected and ACTIVE, or Edit already on) | Mode toggle button (§2) → `selectMode` |
| `g` | Add group — under selection when a selection gives a parent, else at top level | Editing, Add ▾ enabled (`enabled` in the workbench) | Add ▾ item of the same name |
| `G` | Add group at top level | Editing, Add ▾ enabled | Add ▾ → Group at top level |
| `w` | Add work package — under selection when a selection gives a parent, else at top level | Editing, Add ▾ enabled, and (selection gives a parent or a root group exists) | Add ▾ item of the same name |
| `W` | Add work package at top level | Editing, Add ▾ enabled, root group exists | Add ▾ → Work package at top level |
| `e` | Create estimate / Edit estimate for the **selected** work package (selection, not the focused grid row) | Editing, editors ready, project ACTIVE, selection is a current `WORK_PACKAGE` | Item details footer → Create/Edit estimate |
| `i` | Edit item (selected) | Editing, editors ready, project ACTIVE, an item is selected | Item details footer → Edit item |

Each launcher calls exactly the handler the visible control calls, so guards (editor guard, name prompt,
Change Set chooser first, freshness gate) are unchanged. A launcher never bypasses a disabled control: its
`available` predicate is the same expression that disables the control. Retire has no hotkey (destructive).
`g`, `w`, `e` and `i` act on the **selected** item (`activeView.selectedId`), never on a row that merely has
focus; ↑/↓ in the grid move focus only, Space selects and keeps focus in the grid, Enter selects and moves focus
to the pane tab (existing `daily-grid.tsx` behaviour). The empty-project state's **Add group** button
(`workspace-empty-project.tsx`) is also a `g` launcher with the same hint.

### 1.3 Scopes in which a global launcher does nothing

A single `shouldIgnore(event, context)` predicate, applied before lookup, in this order:

1. Single-key shortcuts are off (§1.1), `event.defaultPrevented`, `event.isComposing` (or `keyCode === 229`),
   `event.repeat`, or Ctrl/Alt/Meta held.
2. **Text entry:** the event target (or `document.activeElement`) is an `input` whose type is not one of
   `button, checkbox, radio, range, color, file, submit, reset, image`, a `textarea`, a `select`, any
   `[contenteditable]` element, or has role `textbox`, `combobox`, `searchbox` or `spinbutton`.
3. **Modal or overlay open:** `dialog:modal` exists; an app-bar menu or Add ▾ popup is open
   (`.app-menu__popup:popover-open`); the filter panel popover is open; the project switcher popup is open;
   a field-help popover is open; the guided tour overlay (`[data-tour-overlay]`) is present.
4. **Editor open:** an editor session exists (`editor.session !== null`: pane editor, Change Set chooser,
   phase list or retained modal editor), or the Create/Import/Refresh project dialog or Name dialog is open.
5. **Action unavailable:** the action's `available(context)` is false (Viewing where Edit is needed, disabled
   control, no suitable selection). Nothing is announced; the key simply does nothing.

When a launcher fires it calls `preventDefault()`. Listener: one `keydown` listener on `document`, **bubble**
phase, so component handlers (menus, grid, editors, Escape layers) run first and can `preventDefault`.

### 1.4 Editor-local keys (not in the registry)

Owned by the editor host `EditorModal` (`src/features/editing/editor-modal.tsx`), for both pane and dialog
variants, via an `onKeyDown` on the host root:

| Key | Fires when | Does |
|---|---|---|
| **Shift+Enter** | Focus is in an eligible field (below) of this editor, and the editor has a preview action | Clicks the editor's Preview button (`data-editor-preview`) if it is enabled; otherwise nothing |
| **Enter** | Focus is in an eligible field of this editor | Clicks the editor's primary Save/Create button (`data-editor-primary`) if it is enabled; otherwise nothing |
| Escape | unchanged (ADR-075 §5.4) | — |

- **Eligible field:** a single-line `input` (text, search, number, email, url, tel, password, or no type,
  including `NumericInput`) that is inside this editor's body and not disabled/read-only. **Not** a textarea
  (Enter keeps inserting a newline; neither shortcut fires), not a `select`, checkbox, radio or button (native
  behaviour stays: Enter on a button activates that button).
- **Never fires** during IME composition (`event.isComposing` / `keyCode === 229`), when Ctrl/Alt/Meta is held,
  when `event.defaultPrevented`, while the inline discard/unknown-outcome confirmation is open (`asking`, the
  body is already inert), in the read-only draft after a profile change, while `busy`, or when the event comes
  from a nested dialog, popover or field-help control (the target must be inside this host root and not inside
  a nested `dialog`, `[popover]` or `.field-help`).
- For **every** Enter and Shift+Enter from an eligible field the host **always** calls `preventDefault()`
  (Chrome/Edge also submit natively on Shift+Enter in a single-line input). Native implicit form submission
  therefore never runs alongside the shortcut: no double submit, Enter never saves when Save is disabled, and
  **Shift+Enter never saves** (in editors without a preview it does nothing). Clicking the existing button reuses
  its own guards; the host adds no second save path.
- **Save stays disabled until a fresh preview** (unchanged). With a stale preview, Enter does nothing and the
  footer note says so; add "(Shift+Enter)" to the estimate footer notes that ask for a preview, for example
  "Preview the calculation (Shift+Enter) to enable saving."
- **Focus after a keyboard preview:** the estimate form's fieldset is disabled while previewing, which drops
  focus to the page and today moves it to the Preview button. When the preview was started by Shift+Enter, focus
  returns to the originating field after the preview settles (if it is still connected and enabled), so the
  next Enter saves. A preview started by a click keeps today's behaviour.
- Editors with a preview: estimate editor only. Editors with Enter = primary: estimate, item (scope), phase,
  Change Set, Project setup, vocabulary, Create project. Retirement and import/refresh dialogs keep their
  current behaviour (no Enter shortcut: their primary actions are confirmations of reviewed changes).

## 2. Mode control as a split button (OW-1)

Anatomy (left to right, one visual control in the app bar, `role="group"` `aria-label="Mode"`):

```
┌──────────────────────┬────┐
│ [eye]  Viewing       │ ▾  │      Editing:  [pencil] Editing  │ ▾
└──────────────────────┴────┘      Paused:   [pencil] Editing paused │ ▾  (both halves disabled)
   toggle button          chevron menu button
```

- **Toggle button** (main part): icon + visible state label (`Viewing` / `Editing` / `Editing paused`).
  Accessible name `"<label>: switch to Editing"` or `"<label>: switch to Viewing"` (label-in-name, WCAG 2.5.3).
  `aria-keyshortcuts="M"` and tooltip `title="Shortcut: M"` when single-key shortcuts are on (the title does not
  repeat the accessible name, so screen readers do not read it twice). The toggle keeps the class `mode-trigger`
  (and `mode-trigger--<state>`): `editor-modal.tsx` falls back to focusing `.mode-trigger` when a dialog's opener
  is gone. Click → `onSelect(state === "editing" ? "view" : "edit")`, i.e. the existing `selectMode`
  (editor guard, name prompt when no name, `setChosenProject`, `editor.end()`, notice cleared). Entering Edit
  does **not** open the Change Set chooser; the chooser still opens on the first edit action (unchanged).
- **Chevron button:** `aria-label="Mode options"`, `aria-expanded`, opens the existing mode menu (Viewing /
  Editing choices with hints) unchanged; ArrowDown on the toggle also opens the menu (today's trigger behaviour).
  **Implementation (single choice):** add an optional `leading` slot to `AppMenu`, rendered inside the
  `app-menu` wrapper before the trigger, so the wrapper's blur and outside-press handling cover both buttons;
  `AppMenu` exposes an `open()` for the slot (for example via a render prop `leading={open => …}`) so ArrowDown on
  the toggle can open the menu. The trigger becomes the chevron only. Escape and choosing an item return focus to
  the **chevron** (the menu's trigger, today's `close()` behaviour). `modeMenuName` may be replaced by
  `modeToggleName(state)` plus the chevron name; update callers and tests in the same change.
- **Names:** the wrapper `role="group"` is named "Mode control"; the popup keeps `aria-label="Mode"`.
- **States:** both halves share one disabled state and the existing visible reason (`mode-menu__reason`,
  `aria-describedby` on both buttons). The polite `mode-announcement` live region stays.
- **Guided tour** (`src/features/tour/**`, T2): the steps `edit-mode-menu` ("Click Viewing … to open the mode
  menu", waits for the Editing item) and `edit-mode` ("Choose Editing") become one step **"Switch to Editing"** —
  body "Click Viewing in the app bar to switch to Editing. Edit mode prevents accidental edits; it is not
  authorization. The amber editing bar under the tabs shows your name and the Change Set." — targeting the toggle
  (by its new accessible name, `displayName` "Viewing") and advancing when the Change Set button is visible.
  Update every other step that targets the mode control (including the `staffing-edit` path), the resume mapping in
  `tour-state.ts` (step indices shift by one), bump the tour run `version` (3 → 4) so stored runs of the old
  shape are discarded rather than resumed at a wrong step, and update `tour-state.test.ts` and the tour e2e spec.
- **Visuals:** one bordered pill with a 1 px internal divider in the current `mode-trigger--<state>` colours;
  chevron segment 28 px wide; total height unchanged; focus ring per segment. Compact laptop (1280×720) keeps the
  label; the existing compact rules in `16-empty-compact-shell.css` apply to the toggle part.
- Focus stays where it was after a click (on the toggle) or `m` (on the previously focused element); the label
  change is announced by the live region. When the name prompt opens, focus returns to its opener (the toggle
  after a click, the previously focused element after `m`) when it closes.

## 3. Keyboard shortcuts page (OW-4)

- **Placement:** Help (?) menu item **Keyboard shortcuts** with a right-aligned `<kbd>?</kbd>` hint, between
  Guided tour and the field-help toggle. Also opened by `?`.
- **Form:** a native modal dialog in the style of About ScopeSigma (`src/features/help/keyboard-shortcuts.tsx`),
  title "Keyboard shortcuts", close button and Escape; focus returns to the opener (Help trigger, or the
  previously focused element when opened by `?`).
- **Content** (generated from the registry for global launchers, so the page cannot drift; static rows for the
  rest), one table per group with columns *Key* (`<kbd>`) and *Action*:
  1. **Anywhere** — `?` Keyboard shortcuts; `M` Switch between Viewing and Editing.
  2. **In Editing** — `G`/`Shift+G`, `W`/`Shift+W`, `E`, `I` as in §1.2, with the plain-language
     "under the selection, or at top level" wording.
  3. **In editors** — `Shift+Enter` Validate calculation (estimate editor); `Enter` Save, when Save is enabled
     (Save needs a current preview in the estimate editor); `Escape` Cancel; "In a multi-line field, Enter adds a
     new line."
  4. **Scope grid, row mode** — ↑/↓ and Home/End move rows; Ctrl+Home/End reach the
     first/last row; PageUp/Down move by fully visible rows. Right expands a collapsed group,
     otherwise enters cells; Left collapses an expanded group, otherwise moves to its parent.
     Space selects/opens with focus staying; Enter opens and focuses details.
  5. **Scope grid, cell mode** — Left/Right move cells; Left on the first cell or Escape
     returns to the row. Up/Down, Ctrl+Home/End and PageUp/Down keep the column; Home/End
     reach the first/last cell. Enter activates title/details, review/Calculation or a full-value
     dialog, otherwise opens details; Space selects/opens with focus staying.
  6. **Moving around** — F6/Shift+F6 cycle areas; column filters, resizers, pane tabs and
     separators, project switcher, menus and popup keys retain their existing behavior.
- Intro line: "Shortcuts do nothing while you type in a field, while a menu, dialog or editor is open, or when
  the matching button is unavailable."
- The **Single-key shortcuts** checkbox (§1.1) with hint "Turn off if single keys interfere with assistive
  technology. Editor keys stay on."
- Display keys as capitals (`M`, `Shift+G`); show the `?` key as `?`.

## 4. Shortcut hints on controls

- Every control with a global launcher gets `aria-keyshortcuts` (`M`, `G`, `Shift+G`, `W`, `Shift+W`, `E`, `I`,
  `?`) and a native `title` tooltip "<action> (<key>)", only while single-key shortcuts are on.
- Menu items (Add ▾, Help ▾) show a visible right-aligned `<kbd class="shortcut-hint">` with the key
  (`aria-hidden="true"`; the `aria-keyshortcuts` attribute carries it for assistive technology).
- Editor buttons: Validate calculation gets `aria-keyshortcuts="Shift+Enter"` and title "Validate calculation
  (Shift+Enter)"; the primary Save gets `aria-keyshortcuts="Enter"` and title "<label> (Enter)". These are not
  affected by the single-key switch.
- `title` is a convenience only; the shortcuts page is the accessible reference.

## 5. Required-field marker (OW-3)

- `Field` derives `required` from its control child (`child.props.required === true`; `NumericInput` passes
  `required` through) and renders `<span class="required-marker" aria-hidden="true">*</span>` directly after the
  label text, inside the `label`. No new prop is needed; an explicit `required` prop on `Field` may override the
  derived value for wrappers whose control is not a direct child.
- Native `required` stays on the control (it supplies `aria-required`). No legend (owner choice).
- Style: `color: var(--error)`, `font-weight: 600`, `margin-inline-start: 2px`; both themes already meet
  contrast for `--error` on the surface. Meaning is carried by the glyph, not the colour (invariant 20).
- Hidden-label fields (allocation and resource rows): the marker follows the label and is therefore hidden
  too; add a visible marker to the matching visible column headings ("Target *", "Phase *", "Hours *",
  resource columns likewise), keeping the headings `aria-hidden` as today.
- A field that is conditionally required (for example the override hours/reason when the override checkbox is
  on, or units when a resource is chosen) shows the marker exactly when the control has `required`.
- Required controls outside `Field` get the same marker: the create-baseline dialog **Baseline name** (add
  native `required`; the server already requires it, `baselines/route.ts` `min(1)`), and any other
  dialog control with `required` found by `grep -rn "required" src/features` in the T3-owned files.
  Export a `RequiredMarker` component from `editor-modal.tsx` for these.
- Checklist of dialogs to verify: Create project (code, name), Phase (name, position if required), Add/Edit item
  (title and any required selects), Estimate (calculator, required inputs, allocation target/phase/hours),
  Change Set (reason, internal reason), Create baseline (name), Your name dialog **not** in scope
  (owned by attribution; leave unchanged).

## 6. Keyboard-only flow and focus order (acceptance path)

Start: Scope tab, project ACTIVE, Viewing, focus anywhere outside a text field.

1. `m` → Editing (Name dialog first if no name; Enter in its input saves, focus returns to its opener).
2. Move to a group with ↑/↓ in the grid and press `Space` to select it (or select nothing). `w` → Add work package. If no Change Set is chosen, the
   chooser opens in the pane with focus on its first control; choose with arrow keys/Tab and confirm; the work
   package editor resumes with focus in **Title**. Type the title, `Enter` → Save.
3. After the save the new item is selected (existing post-save behaviour). Focus lands where the existing
   post-save logic puts it (grid row or pane; `workspace-editor-coordination.ts`); it must not be inside a text
   field, so `e` works next. T2 verifies this and fixes focus only if `e` would otherwise be swallowed. Right after
   a save `editorsReady` is briefly false, so `e` does nothing until editing information is current; tests wait for
   the ready state (the item details footer buttons enabled) before pressing it.
4. `e` → Create estimate. The calculator is pre-selected (OW-5); focus goes to the **first calculator input**
   (`data-autofocus` on it when a default calculator was applied; otherwise the Calculator select as today).
   Direct Hours: focus is in *Direct effort hours*; type hours; the single allocation row follows (OW-6).
   Legacy PSP: focus is in *Size or direct hours* (its first single-line input, so Shift+Enter works at once;
   *Work package type* is reached with Shift+Tab).
5. `Shift+Enter` → preview; focus returns to the field (§1.4). `Enter` → Save estimate.
6. With the item still selected, `e` → Edit estimate; `i` → Edit item.

Launcher focus return: when an editor started by a hotkey ends without a save, focus returns to the element
that was focused when the key was pressed (if still connected and usable), else the existing
`focus-return.ts` order (launcher → row → Details toggle → Search). Pass that element as the launcher.

## 7. OW-2 — stay in Edit after Create project

In `workspace-screen.tsx` `CreateProjectDialog.onCreated`:

- Keep `setEditMode(true)` (remove `setEditMode(false)`); `setChosenProject(id)`; close the dialog;
  `editor.end()`; set a one-shot `pendingChooser = id`.
- When `projectId === pendingChooser` and `editorsReady` for that project, start the Change Set chooser once
  (`editItem({ kind: "change-set" })`, the same path as the editing bar's Choose) and clear `pendingChooser`.
  Clear it also on project switch, mode change, actor change or if the chooser cannot start.
- `editItem` clears the save notice when it starts a session (`workspace-editor-coordination.ts`), so set the
  notice **after** `editItem({ kind: "change-set" })` in the same effect, not in `onCreated`. A Playwright check
  asserts the notice is visible while the chooser is open.
- Notice: "Project created. Choose a Change Set to start editing (BOOTSTRAP · Create project is available), then
  open Project setup."
- Cancel in the chooser leaves the user in Editing with "No Change Set chosen" (unchanged behaviour).
- Import project keeps its current behaviour (out of scope).

## 8. OW-5 — calculator default for a new estimate

- **API:** add `projectSequence: number` to each current estimate in the editing snapshot
  (`src/contracts/editing.ts` estimate type, filled from `estimate_revisions.project_sequence` in
  `src/application/editing-queries.ts`). Read-only, additive; no other contract change.
- **Rule** (pure function, for example `defaultCalculatorId(snapshot)` in a new
  `src/features/editing/estimate-defaults.ts`): over `snapshot.items` with a current `estimate`, take the
  maximum `projectSequence`; collect the distinct `values.modelVersionId` of the estimates at that maximum.
  Default = that id **only if** exactly one distinct id remains **and** that model is in `snapshot.models` with
  `editable === true`. Otherwise (no estimates, several calculators at the top sequence, historical/read-only or
  unknown model) the default is empty. Never order by revision number, UUID or item order.
- Applied only when a **new** estimate draft is created (no current estimate on the item), through the same
  logic as `chooseModel` (lookup set versions and default inputs of that family). The user can change it before
  preview; preview/save validation is unchanged.
- **Dirty state:** an untouched default draft is not unsaved work. Keep `hasChanges(baseValues, draft)` for
  Save eligibility, but pass `dirty = hasChanges(openedDraft, draft)` to `EditorModal`, where `openedDraft` is
  the draft as first built (defaults and the auto allocation row included). Cancel on an untouched new estimate
  therefore closes without the discard confirmation.

## 9. OW-6 — allocation prefill and follow

- **Auto row:** a new estimate with an editable calculator, at least one allocation target and at least one
  current phase starts with one allocation row: target = the model's first `REQUIRED` target (else its first
  non-`NONE` target), phase = the first current phase in phase order (as `Add allocation` does today), hours =
  the follow value (below). The same applies when *Add allocation* adds a row to an **empty** list.
  Additional rows start at `0` and keep today's target (the model's first non-`NONE` target); only the auto row and
  a row added to an empty list use the first `REQUIRED` target.
- **Follow state** (`follow: boolean`, editor-local, not saved): true for that first row; it ends permanently
  when the user edits that row's hours, when a second row is added, or when the row is removed. Editing its
  target or phase does not end it. Revising an existing estimate never starts follow.
- **Follow value (hours, never percent):**
  - The following row **starts at `"0"`** for both calculators (a blank allocation is `required` in the form and
    rejected by the server schema, so a blank row would block the preview).
  - **Direct Hours:** expected effort equals *Direct effort hours* (`direct-hours.ts`: `expectedEffortHours =
    effort6`). While following, the row's hours mirror the direct-hours input text whenever that text is a valid
    non-negative decimal; otherwise the row keeps its last value. No preview round trip needed.
  - **Legacy PSP:** expected effort is only known from the preview. The first preview (row at `0` or its last
    followed value) returns the expected effort plus, when it differs, an allocation issue. While following, if
    the returned `expectedEffortHours` is non-null and differs (decimal comparison) from the row's hours, the editor
    sets the row's hours to the returned value and immediately re-runs the preview once with the updated draft.
    Only the second result is announced and shown; the first is replaced silently. Never more than one automatic
    re-run per user-initiated preview (expected effort does not depend on allocations). If the re-run fails, show
    its error as for any preview. If the first preview fails (validation or request error), nothing is followed.
- On a calculator change, a following row moves to the new model's required target and resets its hours to the
  new follow value. Non-following rows keep today's behaviour.
- The save rule (allocations equal expected effort exactly), "a changed allocation invalidates the preview" and
  the allocation summary are unchanged.

## 10. Code ownership (disjoint)

| Task | Owns |
|---|---|
| **T2** `task/v0-shell-shortcuts` (primary build server) | `src/features/shell/**` (new `shortcuts.ts` registry + `use-shortcuts.ts` hook + tests), `src/features/scope/workspace-screen.tsx`, `src/features/scope/workspace-editor-coordination.ts`, `src/features/scope/loaded-workspace.tsx` (prop plumbing), `src/features/scope/workspace-empty-project.tsx` (Add group hint/launcher), `src/features/editing/editing-workbench.tsx` (Add ▾ hints, registering `g/G/w/W/e/i`), `src/features/scope/item-details.tsx` (footer hints only), `src/features/scope/focus-return.ts` if needed, `src/features/help/**` (shortcuts page, preference), `src/features/tour/**` (§2 tour steps, resume mapping, version, tests), `src/app/globals.css` (one import), new `src/app/styles/19-keyboard-mode.css`, `src/app/styles/12-app-bar-editing.css`, `src/app/styles/16-empty-compact-shell.css`, `tests/e2e/app-bar.ts` (shared mode helper used by ~44 specs: update its internals for the split button but **keep its exported API and semantics** — `modeMenu`, `modeButton`, `enterEditMode`, `enterViewMode`, `ensureEditMode`, `expectMode`, … — so T3 specs written against the base keep working after the merge), existing specs that assert mode-control names or the OW-2 notice, T2 e2e specs |
| **T3** `task/v0-editor-keys` (second build server) | `src/features/editing/editor-modal.tsx`, `estimate-editor.tsx`, new `estimate-defaults.ts` (+ tests), `scope-editor.tsx`, `phase-editor.tsx`, `change-set-editor.tsx`, `src/features/setup/**`, `src/features/baselines/baselines-screen.tsx` (create-baseline dialog only), `src/contracts/editing.ts`, `src/application/editing-queries.ts` (+ integration test), `src/app/styles/08-editors-dialogs.css`, `11-estimate-dialog-layout.css`, `15-pane-editors.css`, T3 e2e specs |

Shared or unlisted files need the orchestrator first. New e2e spec files are named per task
(`tests/e2e/v0-shell-shortcuts*.spec.ts`, `tests/e2e/v0-editor-keys*.spec.ts`); existing specs that assert changed
text (mode trigger name, OW-2 notice: T2; estimate footer notes, allocation prefill, required markers: T3) are
updated by the task that changes the text. T3 uses the `tests/e2e/app-bar.ts` helpers and never edits that file.

## 11. Test list

**T2 — unit (Vitest):** registry lookup by `event.key` incl. Shift/Caps Lock; `shouldIgnore` for each scope in
§1.3 (each input type, textarea, select, contenteditable, role textbox/combobox, `dialog:modal`, open popover
menu, tour overlay, editor session, IME, repeat, Ctrl/Alt/Meta incl. AltGr, defaultPrevented, switch off);
`available` predicates mirror the disabled states (Viewing, not ready, archived, no selection, group vs work
package, no root group for `W`); preference read/write with throwing storage; split-button accessible names.
**T2 — Playwright (1920×1080 and 1280×720):** toggle click Viewing↔Editing; chevron opens the menu and
ArrowDown on the toggle opens it; name prompt on first Edit; `m` toggles and does nothing in a text field, with
a menu open, in Baselines/Plan; `?` and Help → Keyboard shortcuts open the page, Escape returns focus; switch
off disables `m`/`?` and removes hints; `g`/`w`/`G`/`W`/`e`/`i` open the matching editor (via the chooser when no
Change Set) and do nothing in Viewing or with an editor open; Create project stays in Edit and opens the
chooser, notice visible while the chooser is open; focus return after a hotkey-started editor is cancelled;
guided tour passes the new "Switch to Editing" step and an old version-3 stored run is not resumed.
**T3 — unit:** `defaultCalculatorId` (none; single; tie with two calculators at the top sequence → empty;
top sequence historical/non-editable → empty; lower sequences ignored; not ordered by revision number/UUID);
follow rules (auto row creation, Direct Hours mirroring valid/invalid text, ends on hours edit / second row /
removal, survives target/phase edit, calculator change retargets, revise never follows, legacy one-shot
re-preview decision as a pure helper); editor key scoping (Enter/Shift+Enter from eligible inputs only; not
textarea/select/checkbox/button; not during composition, busy, confirmation open, read-only, nested
popover/field help; disabled Save → no submit and `preventDefault`; Shift+Enter with a current valid preview
previews only and never submits; Shift+Enter in an editor without preview does nothing); `Field`
required-marker derivation; following row starts at `0`.
**T3 — integration:** editing snapshot exposes `projectSequence` equal to the stored
`estimate_revisions.project_sequence` for each current estimate, and nothing else in the contract changes.
**T3 — Playwright (both widths):** keyboard create estimate → Shift+Enter preview (focus back in the field) →
Enter save, for Direct Hours and Legacy PSP (auto re-preview leaves a current, valid preview); Enter does nothing
with a stale preview; Enter in the Change Set internal-reason textarea inserts a newline; red `*` visible on the
§5 checklist and absent on optional fields; calculator default from the last saved estimate and empty for a
project without estimates; untouched new estimate cancels without the discard prompt.

## 12. Open questions for the owner

None. The one judgment call — single keys with an off switch rather than modifier combinations — follows from
the browser/AltGr conflicts and WCAG 2.1.4 above and is reversible in the registry alone.

## Implementation notes (T2/T3, 2026-11-08)

- Inputs with suggestions (`list`/datalist: Size or direct hours, Discipline, Status, Tag category) stay eligible
  for Enter/Shift+Enter. Chrome and Edge consume Enter in an open suggestion popup to accept the suggestion, so the
  page sees Enter only when no suggestion list is open. To be confirmed in the owner retest on Windows.
- The item details footer buttons are also disabled for a project that is not ACTIVE, matching the `e`/`i`
  availability (§1.2).

## Review record

- 2026-11-08: one fresh Claude Opus 5.5 primary reviewer (effort medium requested, runtime reported low; Fast
  off) of `7b127ac..27f5577` → SHIP AFTER FIXES: 2 HIGH (Legacy PSP follow row blank blocks preview; split button
  breaks the guided tour), 4 MEDIUM (Shift+Enter native submit; OW-2 notice cleared by `editItem`; arrows do not
  select; unowned files), 5 LOW, 2 NIT. All fixed in this note by the orchestrator; no owner decision needed.
- 2026-11-08 T2 (`1dc9fb6..1f916bc`): fresh GPT-6 Astra (medium) → SHIP, no findings; fresh Claude Opus 5.5
  (medium requested, low reported) → SHIP AFTER FIXES: 2 MEDIUM (design-system docs; editor rows need T3 —
  shipped together), 4 LOW and 3 NIT. Fixed in `16203a4` and the design-system docs on the integration branch.
- 2026-11-08 T3 (`1dc9fb6..48e039e`): fresh GPT-6 Astra (medium) → SHIP AFTER FIXES (1 MEDIUM initial focus,
  1 LOW docs); fresh Claude Opus 5.5 (medium requested) → SHIP AFTER FIXES (same MEDIUM, docs, 4 LOW, 2 NIT).
  Fixed in `f5a3997` and `b3de1d4` (ref → state for lint); Astra re-check of the fixes requested.

### Grid keyboard amendment (#123)

Rows remain the entry mode. Right on an expanded group or leaf enters cells; Left/Right
move across cells, Up/Down keep the column, Home/End reach the row's first/last cell,
and Escape or Left at the first cell returns to the row. Ctrl+Home/End reach the first/last
row; PageUp/Down move by fully visible rows in either mode. Enter activates title/details,
Estimates/Calculation or a truncated value dialog; Space opens details and keeps focus.
The body has one roving Tab stop; in-row controls never enter the Tab order. Tab/F6 restore
the last row/cell or the first row if removed. Header stops remain unchanged.

### Grid focus retention (#123 review amendment)

The cursor row stays mounted during virtual scrolling: wheel scrolling preserves DOM focus
without scrolling back. Tab/F6 restore the last row or cell. The cursor stores the column id;
if a Scope/Estimates or review-profile change removes that column, re-entry uses the same row
in row mode. If the row itself is gone (for example, after filtering or collapse), use the first row.
Pointer focus on any row descendant (including a cell or button, also after a drag) always
returns to row mode. Keyboard targets stay below the sticky heading and unpinned cells are
revealed beside the pinned columns.
