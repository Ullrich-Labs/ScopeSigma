# FilterChip

An editable chip for one active column filter in the grid toolbar, with a remove button and a Clear all text action.

- **Consumer provides:** the filter summary ("Discipline: Systems, Software"), an edit handler (opens the filter panel), a remove handler, and an accessible name stating the full filter.
- 26px pill, `accent-subtle` fill, `control-border`. Long summaries truncate with an ellipsis; the full text is in the title and accessible name.
- `.is-stale` (dashed border on `warning-subtle`) marks a filter whose value no longer exists.
- The Filters ▾ trigger shows a `filter-count` Tag when filters are active.
- Chips stay on one line: the list shrinks chips with an ellipsis, then scrolls sideways; Clear all stays visible. Never wrap the chips.
- Hand-written from `17-filters.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div class="sd-preview"><div class="filter-chips" style="flex:1"><div class="filter-chips__list">
  <span class="filter-chip"><button class="filter-chip__edit" title="Discipline: Systems, Software">Discipline: Systems, Software</button><button class="filter-chip__remove" aria-label="Remove Discipline filter"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button></span>
  <span class="filter-chip is-stale"><button class="filter-chip__edit" title="Phase: Concept (no longer exists)">Phase: Concept</button><button class="filter-chip__remove" aria-label="Remove Phase filter"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button></span>
  </div><button class="filter-chips__clear">Clear all</button>
</div></div>
```
