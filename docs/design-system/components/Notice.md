# Notice

A block notice inside a dialog or pane: warning, error, destructive review, or a one-line success.

- `.editing-notice`: `warning` text on `warning-subtle` with `warning-line` border, for things to check before saving.
- `.editing-error`: `error` on `error-subtle`, for validation that blocks saving. List several problems as a `<ul>`.
- `.editing-notice--destructive`: CircleAlert icon, a 3px `error` left stripe and the words "… is permanent", before an irreversible action. Pair with an acknowledgement checkbox and a `danger-action` ToolButton.
- `.editing-success`: one line of `success` text after a save.
- Hand-written from `08-editors-dialogs.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div class="sd-stack">
  <div class="editing-notice">This work package has phase allocations in a historical phase version.</div>
  <div class="editing-error">Base hours must be a number with a dot as the decimal separator.</div>
  <div class="editing-notice editing-notice--destructive" tabindex="-1"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg><p><strong>Retirement is permanent.</strong> 3 work packages and their estimates leave the totals. History keeps them.</p></div>
  <p class="editing-success" style="margin:0">Saved to Change Set CS-14.</p>
</div>
```
