# ADR-078 — Walkthrough feedback: mode toggle, keyboard shortcuts and editing defaults

**Status:** Accepted by owner on 2026-11-08 (D-143). Amends the D-096 pilot-first freeze for the named
items only. No schema, migration, calculation or stored-data change; one additive read-only API field (decision 5).

## Context

The owner approved the D-139 walkthrough on `376cc7e` on 2026-11-08: every step passed
(record). The owner then asked for
suggestions OW-1 to OW-6 to be done inside V0 before the final approval (H-6). They also moved two
larger ideas to future plans.

## Decision

1. **OW-1 Mode toggle.** A plain click on the mode control switches Viewing ↔ Editing; its chevron
   still opens the menu. A global hotkey also switches mode. Entering Edit keeps the name and
   Change Set guards; the control remains an accidental-edit guard, not authorization (invariant 21).
2. **OW-2 Stay in Edit after Create project** and open the Change Set chooser for the new project.
3. **OW-3 Required fields** show a red `*` after the label, with no legend (owner choice: an established
   convention). The asterisk glyph carries the meaning, so colour is not the only signal (invariant 20).
   Native `required`/`aria-required` stays for assistive technology.
4. **OW-4 Keyboard concept.** A keyboard-shortcuts page under Help (?) (also opened with `?`), shortcut hints on
   controls, hotkeys for adding items and opening Create/Edit estimate and Edit item, Shift+Enter =
   Validate calculation and Enter = Save in editors. Save still requires a fresh preview. Global launchers never
   fire while typing, while an editor or modal is open, or where the action is unavailable. Editor-local keys act
   only inside their editor, never in a textarea (Enter stays a newline) or during IME composition, and yield to
   an open inline confirmation.
5. **OW-5 Calculator default.** A new estimate pre-selects the calculator of the project's most recently
   saved estimate, ordered by the existing `estimate_revisions.project_sequence`, exposed as one additive
   read-only field in the editing snapshot. If the latest estimates use different calculators, or the calculator is
   historical, no default is set. It is a draft default only: the user can still change it, and preview/save validation
   is unchanged.
6. **OW-6 Allocation prefill.** The first allocation row pre-fills with the expected effort hours and
   follows it while it is the only, unedited row. The rule that allocations must equal expected effort exactly is unchanged.
7. **Future, not V0:** F-010 calculator version catalogue (read-only first; published versions stay
   immutable, invariant 16; the read-only first step was later amended into V0 by D-145 /
   [ADR-079](ADR-079-read-only-calculator-version-catalogue.md)) and F-011 project-wide commercial settings with visible per-item overrides
   (needs its own decision on revisioning and on its effect on existing estimates).

The plan is in v0-walkthrough-feedback-plan.md.
UI design ownership follows D-136/D-138: Opus designs, Sol implements the approved design.

## Consequences

- One shared shortcut registry; shortcut choices are checked against Chrome/Edge on Windows.
- Operator guide, quick start and walkthrough steps need refreshing for the mode control, Create project
  and required markers.
- The owner retests briefly on the validation environment after deploy; H-6 follows on that revision.
