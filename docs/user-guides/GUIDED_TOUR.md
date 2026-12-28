# Guided tour — behaviour notes

**Users read the [guided tour manual](../manuals/guided-tour.html) ([PDF](../manuals/guided-tour.pdf)).**
This page keeps the detailed behaviour notes for maintainers and reviewers (v0.8.4).

If your installation uses Microsoft Entra ID, sign in with your organisation's
account before opening **Help (?) → Guided tour**. In unprotected local mode,
enter **Your name** and choose **Save name** if prompted. Then choose
**Create practice project and start**. Closing the start dialog or the finished tour returns
focus to the Help button (D-137 / ADR-075). Each run creates a fresh `TOUR-YYYYMMDD-HHMMSS`
project (UTC, with a short suffix on collision), named **Guided tour practice ·
synthetic**, and one **Tour start** baseline. Practice projects start hidden from
the project list. Turn on **Show hidden projects** in the project switcher to find them again. Existing projects
are not reset. The owner can remove whole hidden projects with the password-gated
super-admin purge (ADR-049).
If preparation fails or its response is lost, a partial or additional practice
project can remain; retrying creates a fresh project rather than resetting it.

The tour record at the end links to **Help (?) → User manual**, the project manager manual served by the app (#767).

Follow the outlined control and the adjacent text through five use cases: scope
and history, estimate preview/save, independent resource FTE, a second baseline
and its contributions, and the backup dialog. The tour uses resource assignments in
Scope. For the read-only Staffing tab, which appears only when the server has staffing data for the project (#767), see the [PM manual](../manuals/pm-manual.html#staffing). The practice values are 48 estimate
hours, 48 allocated hours and a 50% PLC assignment (0.5 FTE). Ordinary validation,
the Viewing/Editing mode control, conflict handling and immutable history apply. Optional backup capture
includes **all projects**, not just practice data; choose **Skip step** to omit it.

Explanation steps have **Next** and outline read-only content: the Scope grid,
history heading, preview totals, resource table, contribution reconciliation or
backup explanation. They do not outline Save, Close, capture or tab controls.
The estimate editor opens in the Details pane (D-137 slice 9; on a compact laptop it
fills the workspace, with **Back to grid**). In its preview, review the proposed totals,
choose **Next**, then choose **Save estimate** in the pane footer; after the save the
pane shows the work package's **Calculation** tab. If that save has already succeeded before its instruction is
reached, the existing saved notice completes the save step even though the editor
and button have closed. The tour does not send another save. The two "Click Control logic" steps that follow
the estimate save and the resource assignment save move on by themselves when Control logic's details are already open
(**Edit item** or the **Resources** tab visible). Below about 968 px the Details pane then fills the workspace and
hides the grid, so there is no grid row to click (R2 review 2026-11-06).

The **Switch to Editing** step outlines **Viewing** in the app bar: click the label
to switch directly to Editing (D-143 / ADR-078). The separate chevron, **Mode options**,
opens the menu outside the tour. The amber editing
bar under the tabs then shows your name and **Choose reason** (D-137 slice 8): three steps
open the Change Set chooser in the Details pane, select **EDITING-SETUP** and choose
**Use Change Set**. The resource assignment exercise later only confirms the working Change Set
(**Next**); if it was lost (reload, project change), **Edit item** opens the chooser
first. To open **Download backup**, one step outlines **Settings** (the gear) and
the next outlines **Download backup** in that menu. While an app-bar menu is open,
the tour card keeps clear of the whole menu as well as the outlined control; Escape closes the menu
first (the step is unchanged; reopen the menu to continue), and Next, Back or Skip in the card leave
the menu open. Allocation
rows have Target / Phase / Hours headings. Use Hours in the first row. The percentage field
below Hours converts a share of expected effort to fixed hours. Resource rows
have Resource / Phase / Qualitative only / Assignment · % headings; use Assignment · %
in the first row. Assistive names retain “Allocation 1 hours” and “Assignment 1 · %”.
The tour points out **Import ▾ → Read logged effort from Jira…** in the practice estimate save step.
That action is available in Scope and Estimates while Editing.

Action steps require the real interaction and,
where applicable, a successful application state. **Back** revisits instructions;
it does not undo saved work or reopen a previous editor. **Skip step** records a
skip; skipping a prerequisite may require returning with Back or skipping its
remaining dependent steps. **Exit tour** and Escape request confirmation.

Switching projects pauses observation. Use **Return to practice project** to
continue. Progress is held in this tab's sessionStorage. Reload/return retains
step results and shows “Resumed from the last safe step.” Reopen the relevant UI (for example
the **Switch to Editing** step before the estimate, or **Continue editing**, where you click
**Viewing** to switch to **Editing**); unsaved
editor drafts and previews are not restored or automatically saved. Re-enter the
instructed values. If a save committed just before a reload but its completion was
not observed, inspect the saved values/history and skip the repeated save rather
than inventing another change. A storage failure is reported in the tour; keep
that tab open. Closing the record clears the stored run; starting again creates
another project. Practice edits and projects remain. The stored run is versioned
(version 4 since D-143 combined the mode steps; version 3 added the Change
Set chooser steps); a run stored by an earlier step order is not resumed.

At completion or confirmed exit, **Download tour record** saves client-generated
JSON with the tour version, practice project identity, start/end ISO
times, outcome, per-step completed/skipped/pending status and milliseconds, and
starting viewport. Duration is wall time (including pauses/reloads); step timings
exclude explicit pauses and accumulate revisits. No record is stored server-side.
The file does not include the application revision. Read it under
**Help (?) → About ScopeΣ → Technical details**. Keep the revision with the
record and any screenshots when reporting a walkthrough.

The record is personal walkthrough evidence. It is not automated verification,
original-source validation, pilot authorization or release acceptance. Closing
the tab or clearing session storage can lose the record. Placement and workflows
are targeted at 1440 × 900 and 1280 × 720; the pane becomes a full-width view on narrower windows; the
popover scrolls when space is tight. While a step's control is not on screen (for example the Change Set chooser an
edit action opened first), the card keeps clear of the Details pane footer and of the control that has focus.

The **Field help** toggle in the **Help (?)** menu turns supplementary field and grid-header explainers on or off; the browser remembers the choice.

## Practice project visibility (D-102)

New practice projects are created hidden from the normal project list, with that
flag recorded in their creation audit. Starting, resuming, reloading and **Return to
practice project** select the practice project by stable ID even when **Show hidden
projects** is off. The selected project shows the **Hidden** tag on the project switcher
and in the status bar. Turn on the toggle in the project switcher to find earlier practice projects. Existing practice
projects are unchanged; hide them manually. An owner-configured Super admin can purge
a whole hidden practice project after exact code confirmation and verified backup.
