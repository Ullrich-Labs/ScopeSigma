# SegmentedControl

A compact set of mutually exclusive display modes, such as the Estimates grid's Inputs · Components · Results · All.

- **Markup:** `.review-modes` wrapping `<button aria-pressed>` per option inside a `role="group"` with a label.
- The pressed segment uses `secondary-subtle` fill, `secondary` text and weight 700. The violet marks a view choice, not an action.
- Use for 2–5 short options that change what the grid shows. Use a select for more.
- Progress uses it for the **Show** contract filter (counts in `muted`), the Plan · Trend switch and **Expand to**. Expand to buttons are one-shot actions without `aria-pressed`, because the rows can be opened one by one afterwards.
- Hand-written from `03-shell.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div class="sd-preview"><div class="review-modes" role="group" aria-label="Show columns"><button aria-pressed="false">Inputs</button><button aria-pressed="false">Components</button><button aria-pressed="true">Results</button><button aria-pressed="false">All</button></div></div>
```
