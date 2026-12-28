# Field

A labelled form control inside dialogs and the details pane: label, input, select or textarea, and an optional hint.

- **Markup:** `<label class="editing-field">` with a `<span>` label (600, `text-secondary`), the control, then `<small>` hint in `muted` 12px. Lay fields out in `.editing-form-grid` (two columns, 12px × 18px gaps; one column under 800px); `.editing-field-wide` spans both.
- **Required fields** (D-143): a red `*` (`.required-marker`, `error`, 600, 2px start margin) directly after the label text, `aria-hidden="true"`. `Field` derives it from the control's native `required` (which supplies `aria-required`); no legend. The glyph, not the colour, carries the meaning. Hidden-label row fields (allocations, resources) repeat the marker on their visible column headings.
- Controls are 34px tall, `surface-subtle` fill, `control-border`, `radius-md`, 13px text.
- Checkboxes and radios use `.editing-check` with native inputs tinted by `accent-fill`. Offer only choices the domain supports; baselines are always whole-project snapshots, so never invent per-item inclusion toggles.
- Reject ambiguous input instead of coercing it: show the problem as an `editing-error` Notice.
- PERT estimate lines use a fieldset with a numbered legend, a `line` border and the standard field grid. Each field label includes its line number.
- Plan and Progress use a visibly labelled native **Timeline** select in their toolbars. It is 30 px tall with a `surface` fill and `control-border`, as defined by `.timeline-resolution` in `04-plan.css`.
- Hand-written from `08-editors-dialogs.css`.

## Reference markup

Needs `tokens.css` and `components.css`. Icons are inline Lucide SVGs.

```html
<div style="padding:16px;max-width:560px"><div class="editing-form-grid">
  <label class="editing-field"><span>Title<span class="required-marker" aria-hidden="true">*</span></span><input required value="Interface control document"></label>
  <label class="editing-field"><span>Discipline</span><select><option>Systems engineering</option></select></label>
  <label class="editing-field"><span>Base hours</span><input class="numeric" value="120"><small>Hours per work package, before contingency.</small></label>
  <label class="editing-field"><span>Phase</span><select><option>Design</option></select></label>
</div></div>
```
