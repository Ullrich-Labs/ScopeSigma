# ADR-048 — Persistent Edit mode

Status: Accepted by owner, 2026-10-31 (D-100). Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

## Context

The pilot owner reported that returning to View after every save interrupts consecutive
edits. The View/Edit switch prevents accidental edits; it is not authorization.
D-100 amends the D-096 freeze for this urgent behavior and supersedes D-090's proposed
per-project Allow multi-edit setting and per-user switch. Neither is needed.

## Decision

View remains the initial mode. After entering Edit with a named local profile, saves,
cancel, discard and editor close keep Edit active. Successful saves close the editor
and show **Saved.** The yellow Editing chip remains visible in editable views.

Daily View and Calculation Review retain Edit. Plan and Baselines & Delta pause editing
and disable the switch, while retaining the session intent and Change Set selection;
returning to an editable view restores Edit. Baseline creation/close keeps that intent.
Explicitly switching to View, changing project (including creating/selecting a new
project or a tour project), or losing the named profile ends Edit. Reload starts in
View. Cancelling project creation does not end the current session.

The existing toolbar Change Set selector remains visible and changeable. Its explicit
selection carries across saves and temporary read-only views; no per-save picker or
hidden assignment is introduced. New Change Sets still become the selected choice.
Project switches remount the toolbar and clear its choice, as before.

## Consequences and verification

No schema, migration, attribution, request-ID replay, base-revision 409 handling or
write-protocol change. Editor forms still save one item at a time, with the approved
additive project-setup exception. Dirty drafts still require deliberate discard.
Help, the guided tour and the M6 guide describe the new behavior. Browser evidence at
1440×900 and 1280×720 covers consecutive saves, Change Set visibility/change, editor
cancel/close, editable/read-only navigation, project changes and profile loss. The
full isolated M7 quality gate remains required.

## Amendment 2026-11-05 — D-137 / ADR-075

The yellow Editing chip is replaced by the amber bar "Editing as <name> · Change Set <code> · Change", visible whenever Edit is active, also with the details pane closed. The toolbar Change Set selector moves into that bar (a select until redesign slice 8, then **Change** opens the Change Set chooser in the pane; Change is a guarded transition). A successful save no longer closes the editor: it returns to the saved item's details tab in the pane, with Edit active and **Saved.** in the message stack. Leaving or replacing an editor (row, pane tab, project, Plan, Baselines, Refresh, tour, Viewing switch) is guarded per ADR-075 §4. Plan and Baselines still pause Edit; project change and profile loss still end it (a draft open at profile loss or change follows ADR-075 §4.9; nothing is replayed under another actor). See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
