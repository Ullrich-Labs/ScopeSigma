# Calculator catalogue

Version browser in the fifth workspace tab, Calculators (D-145 / ADR-079), with post-V0 named-Edit authoring under D-166 / ADR-088.

- Reuses `.plan-workspace`, `.plan-card`, `.grid-toolbar`, `.summary-bar` and `.detail-table`.
- `.catalogue-columns`: 5:7 split, 16px gap; even split below 1500px (the Published column `.catalogue-col-published` is hidden there; the date stays in Version details); stack below 1100px. Cards use surface/control-line, 6px radius, no shadow.
- 13px cells, 12px headings; facts have 12px text-secondary labels. Numbers right-align with tabular figures.
- Selection uses surface-selected, an inset selection-bar, weight 650 and double underline. Buttons expose aria-pressed.
- Labelled, focusable `.catalogue-table-scroll` regions contain overflow. They are positioned so absolute screen-reader labels stay inside the scroll region. The versions region is the F6 grid stop.
- Native details/summary reveal lookup entries and stored JSON. Raw identifiers stay inside the JSON evidence disclosure;
  the implementation reference is explicitly labelled code. Publication states and admission are words in both themes.
- Refresh retains focus using aria-disabled while fetching. Loading, error/retry and empty states reuse StatePanel.
- Hand-written in `20-calculators.css`; mirrored in `components.css`. No new colour tokens.

- View remains inspect-only. Edit adds Create calculator / Start PLC calculator and one selected-version action:
  Edit draft or New version. Use existing `.editing-actions` / `.tool-button`; no new color or spacing tokens.
- The authoring modal reuses EditorModal, EditSection and Field, native fieldsets/checkboxes/selects and details
  for worked examples. Save / Validate / Publish stay distinct in the persistent footer; drafts are guarded by
  the existing editor session. Published fields are read-only. Reference-hour assumptions and validation results
  use existing notices with explicit wording.
- Configured details display reference person-hours, unit/bounds and factor applicability in existing detail
  tables/text; estimate preview shows expected component hours and separate contingency. No formula editor.
