# Tag

Small inline labels: counts, project state, filter counts and the estimate kind.

- `.group-count`: child count on a group row (pill, `line` border, `text-secondary`, tabular).
- `.project-tag`: a text state beside a project name ("Hidden", "Archived"), 12px/700, `control-border` outline, `radius-md`.
- `.filter-count`: active filter count on the Filters trigger (`accent-fill` pill, `on-accent`).
- `.estimate-kind`: the Estimate column, using the exact labels of the Estimate filter. `direct` (CircleDot, "Direct") on `accent-subtle` for a work package with any stored estimate, whatever its calculator (Legacy PSP included); `rollup` (Sigma, "Rolled-up") on groups; `none` ("None") in `muted` for an unestimated work package. Calculator input terms ("Entered hours", "Base hours") belong in calculation details, not here.
- Tags state facts in words; never a coloured dot alone.
- Hand-written from `03-shell.css`, `06b-grid.css` and `17-filters.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div class="sd-preview"><span class="group-count">12</span><span class="project-tag">Hidden</span><span class="project-tag">Archived</span><span class="filter-count">2</span><span class="estimate-kind direct"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1"/></svg>Direct</span><span class="estimate-kind rollup"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6a2 2 0 0 1 0 2.4l-4.5 6a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2"/></svg>Rolled-up</span><span class="estimate-kind none">None</span></div>
```
