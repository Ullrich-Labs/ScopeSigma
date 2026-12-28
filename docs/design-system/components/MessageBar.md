# MessageBar

An inline message in the stack under the tabs: icon, text, optional actions and dismiss.

- **Tones:** info (default: Info icon, `message-info-*`), `message-bar--warning` (TriangleAlert, `message-warning-*`), `message-bar--error` (CircleAlert, `message-error-*`). Text stays `text` in every tone; the icon shape and words carry the meaning, the tone colour repeats it.
- **Consumer provides:** the text (lead with the fact, bold the key term), up to two `.message-bar__action` text buttons, and a dismiss button only when dismissing loses nothing. The incomplete-totals warning is not dismissible.
- Use a persistent live region (`role="status"` or `role="alert"` for errors). Never toast.
- Hand-written from `09-messages-status.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div class="sd-stack">
  <div class="message-bar" role="status"><span class="message-bar__icon"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg></span><span class="message-bar__text">Groups sum <strong>Direct Hours</strong> estimates only.</span><button class="message-bar__dismiss" aria-label="Dismiss"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button></div>
  <div class="message-bar message-bar--warning" role="status"><span class="message-bar__icon"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg></span><span class="message-bar__text"><strong>Totals are incomplete.</strong> 6 work packages have no estimate.</span><span class="message-bar__actions"><button class="message-bar__action">Show missing</button></span></div>
  <div class="message-bar message-bar--error" role="alert"><span class="message-bar__icon"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg></span><span class="message-bar__text">The project changed since you opened this editor. Review the conflicts before saving.</span><span class="message-bar__actions"><button class="message-bar__action">Review</button></span></div>
</div>
```

`MessageLink` renders `.message-bar__action.message-bar__link`: an inline-flex anchor with a 4px gap and a 13px ExternalLink icon, opening with `target="_blank" rel="noopener"`. Add the screen-reader suffix “ (new tab)”. Hover underlines; focus-visible uses the 2px focus token outline and 2px offset. Workspace restart bars use this action followed by Dismiss message; Diagnosis restart bars have neither.
