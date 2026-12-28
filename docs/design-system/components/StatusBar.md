# StatusBar

The 22px bar at the bottom of the shell summarising the current view in `caption` text.

- **Consumer provides:** a view summary on the left (truncates) and short facts on the right, joined by the layout gap, not separators.
- Facts that state a mode or visibility use `.status-bar__tag` (700, `text-secondary`): "View", "Hidden", "Editing paused".
- On Scope and Estimates, while grid columns are scrolled out of view, the view summary ends with "· 5 of 13 columns in view" (#768).
- `status-bar-bg`, `status-bar-text`, top edge `status-bar-line`. Saved state is a text button that opens explanatory help on hover, focus or tap.
- At ≤ 320 px window height the status bar is no longer fixed: it follows the content at the end of the page (#122).
- Hand-written from `09-messages-status.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div style="padding:12px 0"><footer class="status-bar">
  <span class="status-bar__view">318 rows · Brake controller upgrade · Scope</span>
  <span class="status-bar__items"><button type="button" class="text-action">Saved state 42</button><span class="status-bar__tag">View</span><span>v0.9.3</span></span>
</footer></div>
```

A recent database restart uses `.status-bar__tag.status-bar__fact` with a 12px RotateCcw icon and a 4px gap before the release line. It is a fact with UTC tooltip and screen-reader text; never a link or button. Existing compact wrapping applies.
