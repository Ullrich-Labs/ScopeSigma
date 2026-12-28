# EditingBar

The amber bar at the top of the message stack while Edit mode is on: who is editing and into which Change Set.

- Before confirmation, the bar shows "Reason for change: none chosen yet" and **Choose reason**.
- After confirmation, it reads "Editing as **name** · Change Set **code** · Change". Names truncate before the bar wraps.
- `editing-bar-bg`, `editing-bar-border`, `editing-bar-text`; focus rings inside use `editing-bar-focus`. This and the Editing mode trigger are the only amber in the app.
- Hand-written from `12-app-bar-editing.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div class="sd-stack"><div class="editing-bar" role="status"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/></svg><span class="editing-bar__actor">Editing as <strong>Ana Ruiz</strong></span><span class="editing-bar__change-set"><span class="editing-bar__change-set-name">Change Set <strong>CS-14 · Customer review round 2</strong></span><button class="tool-button editing-bar__change">Change</button></span></div></div>
```
