# SearchBox

The grid toolbar's search field: Search icon, borderless input, optional clear button inside a 33px bordered box.

- **Consumer provides:** a label (visually hidden or placeholder plus `aria-label`), the query, and a clear handler shown only when the query is not empty.
- Focus shows the `focus` border plus the standard 2px outline on the box.
- 320px wide in the toolbar (240px under 1300px), shrinking to 180px.
- Hand-written from `06a-workspace.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div class="sd-preview"><label class="search-box"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg><input type="search" aria-label="Search scope" placeholder="Search code or title" value="interface"><button aria-label="Clear search" style="display:flex;border:0;background:none;padding:3px;color:var(--muted)"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button></label></div>
```
