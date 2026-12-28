# AppBar

The 72px top bar: wordmark, project switcher, then the mode control, Report a bug (when configured), Help, Settings and the avatar on the right.

- **Consumer provides:** the current project (name, quiet code, Hidden/Archived tags), the mode (View or Editing), and the profile's initials (or an empty avatar when no name is set).
- **Layout:** `.app-header` grid `205px minmax(250px,1fr) auto`, gap 28px, `space-24` sides, `app-bar` background, `app-bar-line` bottom edge.
- **Project switcher.** The 35px trigger (`.project-switcher__trigger`) shows the name first at weight 650, then an 8px gap and an outlined code chip with 13px `muted` text. Name and code show in full whenever they fit (#924). When space runs out the name yields first and ends in an ellipsis; the code chip truncates only past half the trigger width (`.project-switcher__identity` is `display:contents`, so that cap is a share of the trigger). The full name and code remain in the button's accessible name, and each has a native tooltip.
- **Project listbox.** Options share columns for the selection check, project name, code chip and text tags. The name and code keep the same left edges across options. Names can truncate and retain their full option text and tooltip.
- **Mode control** (`.mode-split`, D-143): one pill with two focusable segments. The toggle (`.mode-trigger`) repeats the state in text and icon ("Viewing" with Eye, "Editing" with Pencil) and switches mode on click or `M`; its name is "<state>: switch to Editing/Viewing". The 28px chevron segment (`.mode-options`, name "Mode options") opens the mode menu; ArrowDown on the toggle opens it too. Both segments share one disabled state and the visible reason. Amber (`.mode-trigger--editing`) only repeats "Editing"; keep the `.mode-trigger` class on the toggle (dialogs fall back to focusing it).
- **Icon buttons** (`.app-bar__icon-button`, 36px) need an accessible name.
- **Report a bug** (D-170): a plain `.app-menu__trigger.app-bar__icon-button` with the Lucide `Bug` icon (19px), `aria-label` and `title` "Report a bug" and `aria-haspopup="dialog"`, directly before Help. Rendered only when the server passes a valid `SCOPESIGMA_BUG_REPORT_URL` (default the ScopeΣ GitHub new-issue page); never shown disabled. It opens a standard-width `Dialog` (details on the Dialog page).
- **Shortcut hints:** controls with a single-key shortcut carry `aria-keyshortcuts` and a `title` ("Shortcut: M"), only while single-key shortcuts are on (Help ▾ → Keyboard shortcuts).
- The app bar scrolls away with the page at ≤ 320 px window height (#122).
- Hand-written from `03-shell.css`, `12-app-bar-editing.css` and `19-keyboard-mode.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<header class="app-header" style="grid-template-columns:205px minmax(200px,1fr) auto">
  <div role="group" aria-label="ScopeΣ"><div class="brand__wordmark">Scope<span>Σ</span></div></div>
  <button class="project-switcher__trigger" aria-haspopup="listbox"><span class="project-switcher__identity"><span class="project-switcher__name" title="Brake controller upgrade">Brake controller upgrade</span><span class="identifier-chip project-switcher__code">BCU-24</span></span><span class="project-tag">Hidden</span><span class="project-switcher__chevron"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></span></button>
  <div class="header-status">
    <div class="app-menu mode-split" role="group" aria-label="Mode control" style="display:inline-flex"><button class="app-menu__trigger mode-trigger mode-trigger--editing" aria-label="Editing: switch to Viewing" aria-keyshortcuts="M"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/></svg> Editing</button><button class="app-menu__trigger mode-options mode-trigger--editing" aria-label="Mode options" aria-expanded="false"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div>
    <button class="app-bar__icon-button" aria-label="Report a bug" title="Report a bug"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/></svg></button>
    <button class="app-bar__icon-button" aria-label="Help"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg></button>
    <button class="avatar-trigger" style="padding:2px;border:0;background:none" aria-label="Your name: Ana Ruiz"><span class="avatar">AR</span></button>
  </div>
</header>
```
