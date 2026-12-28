# Tabs

The workspace tab strip: Scope · Estimates · Baselines · Plan · Progress · Calculators · Staffing · History (eight tabs).

- **Markup:** `<nav class="primary-nav">` with one `<button aria-pressed>` per tab; the pressed one is current.
- **Active tab** shows `tab-active-text`, weight 650, `tab-active-bg` and a 3px `tab-active-line` underline, so weight and underline (not colour alone) mark it.
- Baselines, Plan, Progress, Staffing and History pause Edit and preserve the Edit choice for returning to Scope/Estimates. Calculators has no docked details pane or global shortcut.
- No dividers between tabs; 2px gap; 16px horizontal padding. Hover fills `surface-hover`.
- Below 760px window width the eight tabs tighten and the strip scrolls sideways; below 560px window height it drops to 32px tall. Keyboard focus reveals a tab within the scrolling strip. Mouse focus leaves it in place until the click completes.
- The tabs scroll away with the page at ≤ 320 px window height (#122).
- Hand-written from `03-shell.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<nav class="primary-nav" aria-label="Workspace">
  <button aria-pressed="false">Scope</button><button aria-pressed="true">Estimates</button><button aria-pressed="false">Baselines</button><button aria-pressed="false">Plan</button><button aria-pressed="false">Calculators</button>
</nav>
```
