# Grid

The dense, virtualised scope and estimates grid inside a grid card with its toolbar.

- **Consumer provides:** rows (outline code, title, kind, depth, values), the selected row, rows needing attention, and column definitions. The app renders it with TanStack Table and TanStack Virtual.
- **Estimate column** labels are Direct / Rolled-up / None (see Tag).
- **Rows** are 38px. Group rows use `surface-group` (`#dfe3e9` light / `#1f2b40` dark — one step stronger than `surface`, #1039; must differ from `surface-hover` by a luminance ratio of at least 1.07 in both themes) and 600 weight with chevron, folder icon and a `group-count` Tag; leaf rows use `surface`. Hover `surface-hover`; selection `surface-selected`; separators `line-subtle`.
- **Pinned columns:** Outline (112px, `code-text` in `muted`) and Title (with indent guides, a ChevronRight expander and `elevation-sticky` on its right edge).
- **Selection** = `surface-selected` + a 3px `selection-bar` + double-underlined title. **Attention** = a 3px `attention-stripe` + a warning text in the Validation column. Both repeat text.
- **Numbers** right-aligned and tabular; partial rollups add a TriangleAlert `partial-mark`; empty values show "—" in `muted`.
- **Headings:** `surface-heading`, `grid-heading` text, 38px, with funnel filters (`target-min`).
- Hand-written from `06b-grid.css` and `13-workspace-summary-toolbar.css`.

- **Keyboard (#123):** one roving body stop, rows first then cells. Right expands a collapsed
  group or enters its first cell. Cells use Left/Right, Up/Down in the same column,
  Home/End within the row, and Escape (or Left at the first cell) back to row mode.
  Ctrl+Home/End reach the first/last row; PageUp/Down move by fully visible rows.
  Movement never selects. Enter activates title/details, Estimates/Calculation or a truncated
  value dialog; Space opens details with focus staying. In-row buttons never enter the Tab
  order. Tab/F6 restore the last row/cell, or the first row if removed; pointer focus resets
  row mode. Header stops are unchanged.
- **Cell focus:** 2px `focus` outline, inset with `outline-offset:-2px`; pinned cells and
  the grid frame must not clip it. Full-value dialogs restore keyboard focus to the cell.

The cursor row stays mounted during virtual scrolling: wheel scrolling preserves DOM focus
without scrolling back. Tab/F6 restore the last row or cell. The cursor stores the column id;
if a Scope/Estimates or review-profile change removes that column, re-entry uses the same row
in row mode. If the row itself is gone (for example, after filtering or collapse), use the first row.
Pointer focus on any row descendant (including a cell or button, also after a drag) always
returns to row mode. Keyboard targets stay below the sticky heading and unpinned cells are
revealed beside the pinned columns.

## Hidden columns (#768)

When columns are scrolled out of view, the grid frame shows a 36px fade (`surface` to transparent) at that edge:
on the right edge of the scroller, and on the left beside the pinned columns. Each fade holds a 24px round
ChevronLeft/ChevronRight button (`control-border`, `surface`, popover shadow) that scrolls by one column, so the
next column is fully in view; the fade disappears at the end of the scroll range. The buttons sit beside the
treegrid, take no Tab stop (keyboard users reach every column through grid navigation) and leave the F6 cycle
unchanged. While columns are out of view the status bar adds "· 5 of 13 columns in view" (pinned columns always
count; others only when fully visible).

## Width controls (#124)

Header help and funnels are at least 24×24px and pass WCAG 2.5.8 by size.
Below 104px, filtered headers use zero left padding, no gap, and 8px right padding:
24px help + 24px funnel + 8px resize strip = the 56px minimum. Labels and counts hide.
Wider columns keep their gaps; filtered column defaults reserve 6px more for the larger help target. Header targets, including neighbouring resize strips,
touch without overlapping; the header row stays 38px. No spacing exception is claimed.
The 8px column resizers meet WCAG 2.5.8 through the equivalent Columns dialog.
Both Scope and Estimates toolbars use a Columns3 icon tool-button with a visible tip and
aria-haspopup="dialog"; from 1280px it also shows the word "Columns" (#768). Without a rendered grid it stays visible and focusable with
aria-disabled="true", tip "Columns · no columns to show or size" and description "No columns to show or size"; activating it does nothing.
Losing the grid closes the dialog and clears its open request, including during refetch. The backup-dialog lists visible columns with their current width,
the visible Estimates kind (Input / Component / Result / Saved context) in row and button names,
Narrower/Wider (16px), and Fit. Reset all widths restores defaults. Changes apply immediately,
persist through the existing keys and announce the width politely. Controls are at least
24×24px. Bound buttons stay focusable with aria-disabled and a Minimum width / Maximum
width title and description. Close/Escape restores trigger focus; separator keys stay.

The details pane bar has 26×26 Narrow details pane (ChevronsRight) and Widen details pane
(ChevronsLeft) icon buttons before Close. They step by 64px and use the splitter's activity
width persistence. Bound buttons stay focusable with aria-disabled and a Minimum width
for this activity / Maximum width title and description. They hide in full-width view.
The bar keeps its existing tokens; F6 regions and the splitter restore action stay.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div style="padding:16px"><div class="grid-card">
  <div class="grid-toolbar"><label class="search-box" style="width:240px"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg><input aria-label="Search scope" placeholder="Search code or title"></label><span class="grid-toolbar__divider"></span><button class="tool-button">Filters <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button><span class="grid-toolbar__end"><button class="tool-button"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg> Refresh</button></span></div>
  <div role="grid" aria-label="Scope">
    <div class="grid-row grid-heading" role="row"><div class="grid-cell cell-code">Outline</div><div class="grid-cell cell-title">Title</div><div class="grid-cell cell-kind">Estimate</div><div class="grid-cell cell-hours">Expected effort</div><div class="grid-cell" style="width:150px">Validation</div></div>
    <div class="grid-row data-row is-group" role="row"><div class="grid-cell cell-code"><span class="code-text">1</span></div><div class="grid-cell cell-title"><span class="title-content"><button class="expand-button" tabindex="-1" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button><button class="item-link">System design</button><span class="group-count">3</span></span></div><div class="grid-cell cell-kind"><span class="estimate-kind rollup"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6a2 2 0 0 1 0 2.4l-4.5 6a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2"/></svg>Rolled-up</span></div><div class="grid-cell cell-hours"><span class="hours-value">412.0<span class="partial-mark" aria-label="partial"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg></span></span></div><div class="grid-cell" style="width:150px"><span class="attention-note"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg> 1 missing</span></div></div>
    <div class="grid-row data-row is-selected" role="row" aria-selected="true"><div class="grid-cell cell-code"><span class="code-text">1.1</span></div><div class="grid-cell cell-title"><span class="title-content"><span class="indent-guides" style="width:16px"></span><span class="expand-spacer"></span><button class="item-link">Interface control document</button></span></div><div class="grid-cell cell-kind"><span class="estimate-kind direct"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1"/></svg>Direct</span></div><div class="grid-cell cell-hours"><span class="hours-value">240.0</span></div><div class="grid-cell" style="width:150px"><span class="validation-state"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg> Valid</span></div></div>
    <div class="grid-row data-row needs-attention" role="row"><div class="grid-cell cell-code"><span class="code-text">1.2</span></div><div class="grid-cell cell-title"><span class="title-content"><span class="indent-guides" style="width:16px"></span><span class="expand-spacer"></span><button class="item-link">Safety concept</button></span></div><div class="grid-cell cell-kind"><span class="estimate-kind none">None</span></div><div class="grid-cell cell-hours"><span class="hours-value"><span class="empty-value">—</span></span></div><div class="grid-cell" style="width:150px"><span class="attention-note"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg> Needs estimate</span></div></div>
    <div class="grid-row data-row" role="row"><div class="grid-cell cell-code"><span class="code-text">1.3</span></div><div class="grid-cell cell-title"><span class="title-content"><span class="indent-guides" style="width:16px"></span><span class="expand-spacer"></span><button class="item-link">Requirements trace</button></span></div><div class="grid-cell cell-kind"><span class="estimate-kind direct"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1"/></svg>Direct</span></div><div class="grid-cell cell-hours"><span class="hours-value">172.0</span></div><div class="grid-cell" style="width:150px"><span class="validation-state"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg> Valid</span></div></div>
  </div>
</div></div>
```

Actual effort (h) is an optional, initially hidden Scope column with the same right-aligned hours display. It sums matching work packages and marks partial totals; it never changes estimate rollups. The Columns dialog has a Shown checkbox for optional columns; hidden columns retain their width and cannot be resized or fitted.

Completion (%) is also optional and initially hidden. The right-aligned value shows the recorded percentage for a work package. An empty work package cell is labelled “Not recorded” and a group cell is labelled “Not applicable”.

When a phase filter restricts Scope or Estimates to selected phases (#1038), Expected headings name the phase restriction (`Expected in <phase> (h)` or `Expected in N phases (h)`), rows matched only through a resource assignment show `0` with a 12px muted `resource` note (`.phase-origin-mark`), and figures without a phase split (`Quoted`, `Actual effort`, `Completion`, `Buffer`, `Contingency`) carry `· whole WP` headers and are not summed on group rows.
