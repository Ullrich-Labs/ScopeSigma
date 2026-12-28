# ToolButton

The one button shape in the app: a bordered 4px-radius button with an optional leading icon.

- **Variants:** default (`surface`, `control-border`); `primary-action` (`accent-fill` / `on-accent`, at most one per view, for the thing the view is for: "Create baseline"); `danger-action` (`error-subtle`, `error` label: "Retire item"); `icon-button` (borderless 32px square, needs an accessible name).
- **Sizes:** 12px text with 7px/10px padding by default. Inside `.grid-toolbar` the context rule `.grid-toolbar .tool-button` makes it 32px tall with 13px text (30px tall with 12px text under 1300px, so the Edit toolbar keeps one row at 1280×720), and an `icon-button` there becomes a borderless 32px square. An icon button carries `.has-tip` and a `ControlTip` with its name, shown below it on hover and keyboard focus (#768); `.labelled-icon-button` adds an `.icon-button__label` that shows the name beside the icon from 1280px on Scope and 1440px on Estimates (Columns and Refresh in every mode), and the tip still shows on hover and focus. A disabled control's tip reads "<name> · <reason>". Filter-panel footers use 30px.
- **Toolbar fit (#147):** icon buttons in `.grid-toolbar` never shrink (`flex:none`, 32px or 30px square); a toolbar that does not fit on one row wraps instead of squeezing controls (WCAG 2.5.8).
- The Progress Hours by week footer places the secondary close-again button after the note in a start-aligned week-actions group.
- Give labelled icon buttons and responsive triggers like Import their accessible name with a `.sr-only` text span. Use `aria-hidden="true"` on the inline label and tip to keep the name from being announced twice. For `display: contents` wrappers, apply `aria-hidden` directly to the child label and icon.
- **Text actions** (`.text-action`): inherited font in `accent`, always underlined (offset 3px), for inline actions like "Remove". Message-bar actions ("Show missing") are a separate bold style: see MessageBar.
- Labels are verb-first sentence case; menus end with ChevronDown ("Export ▾"). Disabled main buttons use an opaque subtle fill and secondary text with at least 4.5:1 contrast in both themes. Other disabled buttons drop to .45 opacity. An editor footer uses the disabled main-action style while a confirmation makes the footer inert. Say why the action is unavailable nearby. Where the reason must stay keyboard-reachable (Progress **Export hours (.csv)** while a week is blocked), the button keeps focus with `aria-disabled="true"`, the same .45 opacity, a `not-allowed` cursor and the reason as its accessible description.
- Hand-written from `06a-workspace.css`, `07-route-states-responsive.css` and `08-editors-dialogs.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div class="sd-preview"><div class="grid-toolbar" style="border:0;flex-wrap:wrap">
  <button class="tool-button"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg> Refresh</button>
  <button class="tool-button"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg> Export <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
  <button class="tool-button primary-action"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg> Create baseline</button>
  <button class="tool-button danger-action">Retire item</button>
  <button class="tool-button icon-button" aria-label="Details pane"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/></svg></button>
  <button class="tool-button" disabled>Add <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
</div>
  <button class="tool-button">Default size</button>
  <button class="text-action">Remove</button>
</div>
```
