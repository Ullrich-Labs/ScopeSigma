# ADR-064 — Accessibility defect fixes before pilot start

Status: Accepted 2026-11-03 after dual design review (claude-opus-5-5 and gpt-6-astra, both
PROCEED WITH CHANGES, changes applied; record
`reports/delivery/2026-11-03/accessibility-defects.md`) (owner-approved as D-123: night plan
2026-11-03 item A2, chat 2026-11-02 ~20:40 UTC, "accessibility pass as defect fixes, a freeze
amendment for that feature only; defects only, no visual redesign"). M7 maintenance, D-096 freeze
amendment for this feature only. **No migration, no API, schema, calculation or data change.** Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

## Context

The D-096 pilot-first freeze stops presentation and polish work until pilot start unless an owner
decision amends it for one feature. ScopeDelta already has targeted keyboard and semantics
regressions (`tests/e2e/m7-accessibility.spec.ts`, field help, About, View/Edit switch), and
`07_UI_UX_SPEC.md` "Accessibility and density" requires a keyboard-accessible hierarchy and
drawer, visible focus states, labels or icons with every colour, and tooltips that never hold
essential information alone. AGENTS.md invariant 20 says colour never carries meaning alone.
Both Light and Dark themes share semantic colour tokens ("Appearance"). No automated rule-based
audit has run over the main screens, so violations of those existing requirements may be
undetected before pilot participants use the product.

## Decision

1. **Scope: defects against existing requirements only.** Fix accessibility defects measured
   against WCAG 2.2 level AA, the UI spec's accessibility section and invariant 20, on all
   existing screens and dialogs, including: the app header (View/Edit switch, Appearance, profile,
   Field help switch, About), project list, project setup, the Scope/Calculations workspace (View
   and Edit, Change Set picker), estimate editor, phase and resource editors, Plan view,
   Baselines & Delta (comparison tabs), the customer report (HTML), import and refresh dialogs,
   admin/purge, About, guided tour, field help, and route empty/error states.
2. **Allowed changes:** markup semantics (landmarks, headings, table header cells and `scope`,
   label association), ARIA names, roles, states and live regions, focus management (order,
   visible focus, trapping and return in dialogs, Escape), `aria-describedby`/`aria-invalid`
   association of existing error text, and colour token adjustments that keep each colour's hue
   and role. Each token change is tied to a measured failing foreground/background pair, with
   before/after contrast recorded and every use of the shared token checked in both themes.
   Accessible names are added where missing or corrected where demonstrably wrong, keeping the
   D-111 plain-language terms. Where colour alone carries meaning, the smallest visible text or
   existing icon cue in the current style is added. Other visible wording stays unchanged.
3. **Not allowed:** visual redesign, layout, density or size changes, new controls, new features,
   keyboard shortcuts beyond the standard WAI-ARIA keyboard pattern of a widget role already in
   use (dialog, menu, tabs, tree, grid), and changes to product behaviour, calculations, APIs or
   stored data. Fixes must not make edit controls focusable or operable in View mode (invariant
   21), and names or hidden text never use assurance or authentication wording (invariant 22).
   Escape closes a dialog only where that does not discard unsaved input without the existing
   confirmation; dialogs that deliberately block dismissal (purge, commit in progress) keep it.
4. **Triage and evidence:** axe-core (`@axe-core/playwright`, devDependency) runs with the tags
   `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` at 1440×900 and 1280×720, in Light and
   Dark themes; keyboard operation, focus visibility and dialog entry, exit and focus return are
   also checked by hand or by script. Serious and critical violations and clear keyboard or naming
   defects are fixed within decision 2. Moderate and minor findings are fixed when trivial and
   within decision 2, otherwise listed. A finding whose only fix needs a change excluded by
   decision 3 (for example WCAG 2.5.8 target size, 1.4.10 reflow) is not fixed: it is listed as a
   known limitation for a separate owner decision. Enlarging only the transparent hit area of an
   absolutely positioned or text-width control is not a size change when its visible icon, text,
   row height and layout stay the same (applied to field help triggers and delta disclosure
   summaries; code review finding, record). The task record lists each finding's screen
   state, rule, impact, disposition and verification.
5. **Regression guard:** an axe smoke test in the e2e suite visits the main screens and fails on
   any serious or critical violation. Results may be filtered only for an exact (rule ID,
   element selector) pair that is a demonstrated false positive or a decision-4 limitation, each
   with a written reason in the test and the task record; `disableRules`, whole-element
   `exclude()` and excluding a screen or region are not used. It keeps gate time modest (one
   visit per screen state, one width, both themes on at least the main workspace). It is a
   regression check, not a WCAG conformance claim; the product makes no accessibility
   certification statement.

## Consequences

- Presentation-only change with no database compatibility barrier: rollback to the retained
  previous release image restores the previous accessibility defects.
- Every added or changed visible label or text, keyboard instruction and screenshot affected by
  focus or colour changes is listed in the task record for the operator-guide recapture (L-9a).
  `10_TESTING_AND_ACCEPTANCE.md` and `07_UI_UX_SPEC.md` name the axe smoke test;
  `GUIDED_TOUR.md` and `docs/help` change only if their text changes.
- Manual screen-reader testing remains outside V0; the record states what was and was not
  checked.
- Accessibility work beyond defects (for example layout changes for target size, a high-contrast
  theme or new shortcuts) still needs its own owner decision.

## Amendment 2026-11-05 — D-137 / ADR-075

The View/Edit switch becomes the mode menu "Viewing ▾ / Editing"; its accessible name keeps the decision-2 label-in-name fix (it contains the visible label and states the action). The axe smoke test (decision 5) extends to the new menus, details pane, splitter, filter checklists and guard confirmation in both themes. Decision 3 (no visual redesign, layout change or new shortcuts) limited D-123 only; the redesign and its two shortcuts (F6 region cycling, Alt+↓ to open a filter funnel) are authorised by D-137. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
