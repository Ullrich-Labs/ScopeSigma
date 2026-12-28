# Wordmark

The ScopeΣ wordmark, set in type: "Scope" in `text`, "Σ" in `brand-accent`. Σ is the Greek capital sigma U+03A3, set in type, not a math symbol or an E. The app bar shows the wordmark only, with no attribution line (D-150).

- **Markup:** `.brand__wordmark` containing `Scope<span>Σ</span>`, wrapped in a `role="group"` with `aria-label="ScopeΣ"`.
- **Use** once, at the left of the app bar (205px column). Never redraw it as an image, outline it, recolour "Scope", or add a symbol.
- In dark, "Σ" follows `brand-accent` → `secondary` (violet).
- The favicon `src/app/icon.svg` is the only drawn mark: the accent Σ as a stroked path in `#c3adff` on `#141e31`, so it renders without a font (D-162).
- The Σ (Lucide `Sigma`) on rolled-up rows in the Estimate column is a separate, intentional use of the same glyph; keep both.
- Hand-written from `src/features/shell/app-bar.tsx` and `src/app/styles/03-shell.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div class="sd-preview" style="background:var(--app-bar)">
  <div role="group" aria-label="ScopeΣ"><div class="brand__wordmark">Scope<span>Σ</span></div></div>
</div>
```
