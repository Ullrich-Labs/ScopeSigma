# Dialog

A bounded task or confirmation in a native modal `<dialog>`: header band, scrolling body and a fixed footer with a note and the actions.

- **Columns (#124, ADR-090, ADR-104)** gives each row a Shown cell. Optional columns use a checkbox. Required columns say Always shown. Scope starts with Actual effort (h) and Completion (%) hidden. Hidden columns retain their width. Narrower, Wider and Fit stay focusable with aria-disabled and the reason Column hidden. Visibility changes announce shown/hidden and persist per browser. Resetting widths keeps visibility.
  The trigger remains focusable with `aria-disabled="true"`
  and "No columns to show or size" as title and description while there is no grid; activation
  does nothing. Grid loss closes the dialog and clears its open request. Return focus
  uses the explicit trigger, then the row / Details / Search fallback. Row headers use
  13px regular text in `text` on no fill; Adjust aligns left, with a flex action div
  inside a normal table cell. Estimates rows visibly include Input / Component / Result /
  Saved context in row and button names. Reset announces "All column widths reset to
  defaults."; repeated Fit announces again. Header help and funnels pass by 24×24px
  size; narrow filter headers use 24 + 24 + 8px with zero gap in the 56px minimum and
  a 38px header row. Resize strips use the Equivalent exception through this dialog;
  no spacing claim is made.
- **Where:** keep dialogs for Columns (#124), Your name, About, Report a bug (D-151), Download backup, Guided tour start, Share project, Export to Jira, Export to MS Project, Hide project, Purge, Create baseline, New project and the full-value cell view. Item, estimate, retirement, Change Set and phase editors live in the docked details pane (ADR-075 §3), using the same body and footer structure.
- **Item editor (#790).** Work packages show the optional Completion (%) field after Actual effort (h). Use the shared decimal input with field help and a field-level error. Blank means “Not recorded”.
- **Consumer provides:** an eyebrow (the object kind, uppercase `secondary`), a title, a close `.icon-button` with an accessible name, the body, a footer note, and the actions.
- **New tag and New resource type (#931).** Use the standard-width modal over the
  work package editor, with initial focus on Name. Cancel and Escape return to the
  launcher. The footer explains that Create saves the choice immediately. On success,
  return to the same draft with the tag checked or a resource requirement selected.
  The nearby Open Project Setup action uses the workspace's unsaved-changes guard.
- **Gates stay visible:** a task that needs a check first shows it as an action and keeps the primary action disabled until the check passes. Create baseline: Validate project → Cancel → Confirm creation, enabled only with a name and a valid preflight (`baselines-screen.tsx`; that dialog uses `.baseline-dialog` from `05-baselines.css` with the same structure).
- **Copy scope (#603).** The item footer opens a modal with target project and
  parent fields. Use the fixed footer for Preview copy, Cancel and Copy items.
  A persistent status announces the preview counts and changed choices. Each
  unresolved mapping has a labelled select, and each drop warning has a checkbox.
  Cancel and a successful copy return focus to the launcher.
- **Templates (#604).** Use the same copy modal and footer for the library. A
  labelled search and group picker precede the destination fields. The project
  creation modal adds a template picker and keeps the same code and name fields.
  A confirmation dialog states who can read a project after it is marked.
- **Footer:** `.editing-dialog-footer` holds `.editing-footer-note` (`caption`, `muted`; default "No changes are applied automatically.") and `.editing-footer-actions`: secondary actions, Cancel, then the one primary action last. Actions never sit in the scrolling body.
- `surface`, `control-line` border, `radius-2xl`, `elevation-dialog` over `backdrop`. Header on `surface-heading`; footer on `surface-subtle`. Padding `space-22` (18px under 1300px).
- **Editor keys** (D-143): in an editor with a marked primary (`data-editor-primary`) or preview (`data-editor-preview`) action, Enter in a single-line field clicks the primary action when it is enabled and Shift+Enter clicks Validate calculation; both are consumed otherwise, never fire in a textarea, a select or during IME composition. The Change Set chooser, retirement, import and refresh dialogs keep native Enter. The buttons carry `aria-keyshortcuts` and a `title` such as "Save estimate (Enter)". The Keyboard shortcuts dialog (`.keyboard-shortcuts`, 700px) lists every shortcut in `.shortcuts-table` groups with 13px/650 headings.
- **Report a bug** (D-170): a standard-width dialog (`.bug-report-dialog`, `aria-describedby` the intro sentence). "Added to the issue text" is `.bug-report-context` (`surface-subtle`, `line` border) with the four environment items; "Diagnosis log (optional)" is `.bug-report-diagnosis` (same heading, a start-aligned wrapping `tool-button` with the Download icon that stays focusable with `aria-disabled`/`aria-busy` while downloading, and a 12px `text-secondary` hint 6px below). Footer: Cancel (Close after the link was used) and the primary action, an external anchor `.tool-button.primary-action` "Open GitHub" with the 14px ExternalLink icon and sr-only "(opens in a new tab)"; it has initial focus and does not close the dialog. The footer's persistent `sr-only` `role="status"` announces the download and "GitHub opened in a new tab."; a download failure is an `.editing-notice--destructive` alert with icon and words.
- **Export to Jira** (#744, ADR-103): a standard-width dialog (`.jira-export-dialog`). `.jira-export-hint` is an info note on `surface-subtle` with a `line` border, a 3px `secondary` left border, a 16px Info icon and the word "Rovo:". `.jira-export-groups` is a fieldset whose list sits on `surface-subtle` in a `line` border (`line-subtle` between rows, 32px rows, scrolling above 260px); sub-groups are nested lists indented 20px (named "Inside <group>") so screen readers announce the nesting level; each row starts with a 24px disclosure button for its sub-groups (`aria-expanded`, "Groups inside <group>"; an empty spacer for a leaf), and **Expand all** / **Collapse all** `tool-button`s sit above the list, which opens with the top-level groups only (a collapsed group adds "· N ticked groups inside" to its count; #1040). In the Jira export a row shows the title and an 11px `muted` count, then two worded 16px native checkboxes, **Export** and **Epic** (accessible names "Export <group>", "Epic <group>"); included sub-groups have Export checked and disabled in `text-secondary`. A ticked group starts with Epic ticked; the result lists "Not exported: no Epic group above (N)" beside "Not exported: no estimate (N)" (D-224). The MS Project export uses the same list with one checkbox per row (the title is its label) and no Epic tick. Refusals and a failed copy reuse `.editing-notice--destructive` (a failed copy leaves the download and Copy available), "not exported" the warning `.editing-notice`. The footer wraps its three actions (Copy instructions, Download instructions, Close; Rovo only since #753); Close is the primary action. Above the groups, `.jira-export-options` sets two radio fieldsets side by side when there is room (`.jira-export-choice`: 13px/600 legend, 16px native radios in `accent-fill`, an 11px `text-secondary` hint under each option): "Create in Jira" (three modes) and "Work type of work packages" (Task, Story; hidden for epics only). Mode "Work packages under existing epics" adds `.jira-export-keys`, one `.editing-field` text input per Epic group ("Epic key for <group>", placeholder `ABC-123`) whose message uses the field-error style `.numeric-input-error` with `aria-invalid` and `aria-describedby`; the message shows after the field is left or a blocked Copy or Download, which also focuses the first such field, never while a key is being typed; a new mode or group selection clears the messages, and the totals read "Preparing the export…" until the new response arrives (#745). The work-type hint is the radios' description. A third radio fieldset, "Hand over with" (Rovo instructions, Jira importer), switches the footer to Download epics file (.csv) and Download tasks file (.csv) and adds `.jira-importer` below the result: a 13px/600 heading, a numbered step list, a `.detail-table` column mapping with a top caption and, for new epics, `.jira-export-keys` with one "Key of <epic>" field per epic and a status line that the greyed tasks button uses as its description (epics with the same name add their row to the label and a hint with their `grpid-` label; a key typed twice is refused at both fields; a new epics download clears the keys and shows a note, #785); "Hours to check in Jira" lists the first three tasks with their hours (tabular `text-secondary` figures) and the rest in a `<details>` (#757).
- **Read logged effort from Jira** (ADR-105): Preview Jira file is a secondary footer action with
  full-strength text when enabled. Work packages left unchanged and Problem rows are headings nested
  under Preview and use its 14px/600 heading style. Recorded and file hours are tabular and right-aligned.
  The Save header uses a native mixed-state checkbox with a selected count in its accessible name.
- **Share project** (ADR-099): a 640px native dialog with Email address as initial
  focus, a Viewer role default, an Add form, and a People with access table.
  Changes apply immediately. Text distinguishes active and pending access.
  The only Owner row explains its restriction. Removals confirm inline.
  Access history loads on first expansion. On narrow screens each row puts
  Person above Role and Status, followed by a full-width Action row. The body scrolls and Done stays in the
  footer. Escape and Done close when saving finishes.
- **About** (#66): the release label, then the always-visible licence notice `.about-licence` (`caption`, `muted`, 2px above and 10px below), then the source code and third-party notices links (`.about-links`: 13px text on a 24px line box for the target-size minimum, 10px below; links styled as external links: `accent`, underlined, inline 4px gap to the icon), then the Technical details disclosure. The notice names the copyright holder and AGPL-3.0-or-later and refers to the LICENSE and LICENSING.md files; the licence paragraph is plain text. The links below open new tabs with the 14px ExternalLink icon.
- Hand-written from `08-editors-dialogs.css`, `11-estimate-dialog-layout.css` and `src/features/editing/editor-modal.tsx` (shown in flow, without the backdrop).

## Project phases

The phase table in the details pane uses an outlined code chip in a dedicated
column. A phase without a code leaves that cell empty, so the name starts at
the same edge in every row. The name wraps in its own column. The revision is available in a collapsed **Technical details** section beneath it. The list shows Phase duration in working days (or "—" when a date is missing) and the editor links Start date, End date and Phase duration (days) live (D-207). The Edit action can wrap with a long phase name.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div style="padding:16px"><section class="editing-dialog" role="dialog" aria-labelledby="dlg-t" style="max-width:640px">
  <header class="editing-dialog-header"><div><span class="editing-eyebrow">Baseline</span><h2 id="dlg-t">Create baseline</h2></div><button class="icon-button" aria-label="Close"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button></header>
  <div class="editing-dialog-body">
    <p>This captures exact revisions for every active work package, estimate and phase. It does not change working scope or its sequence.</p>
    <div class="editing-form-grid"><label class="editing-field"><span>Baseline name</span><input value="Customer review round 2"></label><label class="editing-field"><span>Version label (optional)</span><input value=""></label></div>
  </div>
  <footer class="editing-dialog-footer"><span class="editing-footer-note">Validate the project before creating the baseline.</span><div class="editing-footer-actions"><button class="tool-button">Validate project</button><button class="tool-button">Cancel</button><button class="tool-button primary-action" disabled>Confirm creation</button></div></footer>
</section></div>
```


The **Company logo** panel uses an inline removal confirmation. Errors
are announced at the file picker, and a successful upload or removal returns
focus to **Choose file**.
