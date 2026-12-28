# Menu

A popup of actions or choices opened from a disclosure button (Export ▾, Add ▾, Settings, the avatar).

- **Consumer provides:** a trigger with `aria-expanded`, an optional uppercase `.app-menu__heading`, and native buttons (`.app-menu__item`) or radios. Items carry a 16px `app-menu__icon`, a label and an optional `.app-menu__hint`.
- `surface`, `control-line` border, `radius-2xl`, `elevation-popover`, 6px padding, opening 6px below the trigger. Items 32px, `radius-lg`, hover `surface-hover`, focus ring inset.
- Disabled items use readable `muted` text (opacity 1) and a default cursor. Use `aria-disabled="true"` to retain keyboard focus when the reason is attached with `aria-describedby`. Keep the focus ring and show the reason in a hint.
- An item with a single-key shortcut shows it right-aligned in a `.shortcut-hint` `<kbd>` (`muted`, 12px mono, `aria-hidden`); the item carries `aria-keyshortcuts`. Hide both when single-key shortcuts are off.
- Group with a 1px `line` `.app-menu__divider`. Checked choices show a Check in `accent` and weight 750.
- Hand-written from `12-app-bar-editing.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div style="padding:16px"><div class="app-menu__popup" role="group" aria-label="Export">
  <p class="app-menu__heading">Export</p>
  <button class="app-menu__item"><span class="app-menu__icon"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg></span><span>Project file (.json)</span></button>
  <button class="app-menu__item"><span class="app-menu__icon"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg></span><span style="display:flex;flex-direction:column;gap:2px">Visible rows (.csv)<span class="app-menu__hint">318 rows with current filters</span></span></button>
  <div class="app-menu__divider"></div>
  <p class="app-menu__heading">Appearance</p>
  <button class="app-menu__item"><span class="app-menu__check"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg></span><span style="font-weight:750">Match system</span></button>
  <button class="app-menu__item" disabled><span class="app-menu__icon"></span><span>Customer report (needs two baselines)</span></button>
</div></div>
```

Diagnosis opens in a new tab after About; its trailing ExternalLink uses `.app-menu__trailing` (auto left margin, muted). **User manual** (#767), after Guided tour, is the same new-tab link pattern with a leading `BookOpen` icon.

In Progress › Hours by week, **Copy for workbook** opens a two-action group headed
**Copy for the customer workbook**. **Copy time-sheet rows** shows the row count,
selected weeks, contract filter and paste columns, with a second line about the paste range.
**Copy remaining effort** shows the package count and contract filter. The visible hints
are also the buttons' accessible descriptions. When work is unassigned, the focusable
`aria-disabled` action opens the assignment dialog and returns focus on close.
