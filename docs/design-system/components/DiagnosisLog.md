# DiagnosisLog

The standalone Diagnosis page uses existing shell tokens. LevelLabel pairs CircleAlert/Error, TriangleAlert/Warning, Info/Info and Bug/Debug; colour repeats a word and shape. Level chips use aria-pressed, a Check, heavier type and accent-subtle fill.

The log uses TanStack Table and Virtual, 34px rows, a roving row tab stop keyed by event id and an inset focus outline. Arrow keys move; Enter/Space expands; right/left expands/collapses. Expanded rows have a chevron, selected fill and selection bar. Details show a definition list, sanitized stack frames and focusable Copy request id. Compact layout shows Time, Level and Action, moving other fields into details.

Accessibility correction to the #112 brief: `aria-expanded` is on the Time gridcell, with `aria-controls` for the detail row. Axe rejects this attribute on a row inside `role=grid` (it is only valid there for treegrid rows). Detail rows have their own row indices and contribute to the grid row count. The sticky header and rows share one horizontal scroller, including at 1024px. The log remains a grid as required by ADR-087.

The toolbar ends with Refresh, Auto-refresh and **Download log (.txt)** (15px Download icon), wrapping below 900px. While preparing, its label is “Preparing download…” and aria-disabled/aria-busy are set. The filtered export is oldest first. A capped download shows a dismissible info notice for the newest 50,000 matching entries; a failure shows an error with Retry. A polite screen-reader status announces the downloaded count. The page's restart warning is non-dismissible, directly after the permanent privacy notice.
