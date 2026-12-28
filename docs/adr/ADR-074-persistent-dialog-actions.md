# ADR-074 — Persistent actions across dialogs

Status: Accepted by owner request on 2026-11-05. Decision D-135.
Amends the D-096 freeze and extends D-134 beyond the estimate editor. Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

The owner passed all four D-134 checks, then identified that project import, Edit
item and other pop-ups still put their main actions inside scrolling content.

Apply the accepted footer pattern throughout modal workflows: preview/validation
when available, Cancel (or Close for inspection), then the final save/create/import/
refresh/confirm action. Keep 9px action gaps. Each action appears once. Supporting
row actions, warning choices, conflict-resolution choices and pagination stay near
the content they affect; the workflow's main actions stay in the footer.

Use a non-scrolling header/footer and a scrolling body, with wrapping controls at
compact widths. Read-only dialogs retain a visible Close action. Preserve native
form association/validation and Enter behavior; preserve busy, invalid, stale,
conflict, warning-acknowledgement, destructive-confirmation and discard guards.
Do not add preview stages to simple editors. Keep data, APIs, formulas, permissions,
existing dialog widths and the D-134 numeric policy unchanged. No migration.

The existing Opus 5.5 Medium design is the basis for this extension; this is a
consistency correction, not a new visual design. Verify desktop and compact-laptop
workflows, long-content scrolling, focus, keyboard form submission and cancellation.

## Amendment 2026-11-05 — D-137 / ADR-075

The footer pattern carries into every details-pane activity: non-scrolling header and footer, scrolling body, Preview/Validate → Cancel (Close) → Save/Confirm, 9px gaps, each action once, `form`-linked submits. Retained modals keep it unchanged and keep `tests/e2e/dialog-footer-check.ts`; pane slices add an equivalent pane-footer check. "Existing dialog widths unchanged" is amended for the pane host only: the item editor is 900–960 px when space allows and otherwise reflows by container query down to about 640 px (D5); the estimate editor keeps its 720 px cap (D1). The owner repeats the D-135 Edit item check in the pane after R4, in the impact matrix's resume order. The import dialog is not changed. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
