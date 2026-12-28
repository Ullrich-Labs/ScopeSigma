# SummaryBar

The slim row of headline figures above the grid card.

- **Consumer provides:** 2–5 tiles, each a `muted` 12px label and a `summary-value` figure with its unit in `<small>`. A coverage tile adds a `coverage-bar` (`attention-stripe` while partial, `success` with `data-complete`) and a TriangleAlert beside a partial figure.
- Labels name the profile when it matters ("Expected effort · Direct Hours").
- `surface`, `line` border, `radius-xl`, tiles divided by `line-subtle`. Tightens under 1300px.
- Hand-written from `13-workspace-summary-toolbar.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div style="padding:16px"><div class="summary-bar">
  <div class="summary-tile"><span>Work packages</span><strong>248</strong></div>
  <div class="summary-tile"><span>Expected effort · Direct Hours</span><strong>12,840.5 <small>h</small></strong></div>
  <div class="summary-tile summary-coverage"><span>Estimate coverage</span><strong>94 <small>%</small> <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg></strong><span class="coverage-bar" role="img" aria-label="94% of work packages estimated"><span style="width:94%"></span></span></div>
  <div class="summary-tile"><span>Quoted effort</span><strong>14,200 <small>h</small></strong></div>
</div></div>
```
