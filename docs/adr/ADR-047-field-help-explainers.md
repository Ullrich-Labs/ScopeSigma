# ADR-047 — Field help explainers with a header switch

Status: Accepted 2026-10-31 for owner-requested D-099. M7 maintenance. Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

## Context

Operators meet several fields whose meaning is not self-evident: calculator inputs
(novelty, integration, safety, reuse, risk likelihood and impact, commercial mode and
buffer rate, size or direct hours), allocation and staffing percentages, phase working
duration, outline code and position, dimension and resource keys, Change Set reasons and
baseline version labels. Editors already show short inline validation notes; they state
rules, not purpose or examples. The owner asked on 2026-10-31 for a hover explainer on
such fields that explains the field, the expected input and gives a small example, and for
a header switch to turn the feature off. D-096 freezes presentation and polish until pilot
start; this explicit owner request amends that freeze for this feature only.

## Decision

1. **One help catalog.** A single typed client-side catalog holds each explainer as
   *what it is*, *expected input* and *example*. Wording must match the implemented
   validation and calculator behaviour (the calculator modules and
   `docs/help/CALCULATOR_AND_ALLOCATION_HELP.md`); it never introduces a rule the code does
   not enforce.
2. **Supplementary only.** Explainers sit next to field labels and selected Daily grid
   column headers. Existing inline notes, validation messages and error associations stay
   unchanged, because tooltips must not hold essential information exclusively (UI spec,
   Accessibility). Self-explanatory fields (title, description, names, dates) get none.
3. **Accessible trigger.** A small labelled help button opens the explainer on pointer
   hover, keyboard focus or click/tap, closes on Escape, blur or pointer leave, and is
   announced through `aria-describedby`. It must not become the labelled control of a
   field's `<label>`.
4. **Header switch.** A header control turns field help on or off. On is the default. The
   choice is a per-browser presentation preference stored under the versioned key
   `scopedelta.fieldHelp.v1` and shared across tabs, like the appearance preference. When
   off, help buttons are not rendered at all, so no inert control remains.

## Consequences

No schema, migration, API, calculation or authorization change. The catalog is a second
place where field semantics are described, so calculator or validation changes must
update it; unit tests pin the catalog's coverage of the wired fields.

Accepted trade-off: Daily grid and Calculation Review header help buttons are ordinary
Tab stops (about 11 in Daily View, up to about 21 in Calculation Review "All") rather than
part of the grid's roving focus. Keyboard users who find them noisy turn Field help off,
which removes every trigger.

## Amendment 2026-11-05 — D-137 / ADR-075

Decision 4 placement: the Field help on/off switch moves from the header to the **Help** menu; the key `scopedelta.fieldHelp.v1`, the default On and "off renders no triggers" are unchanged. Grid header help "?" buttons become visible on header hover or focus, stay in the keyboard order in the header row next to the funnel and resizer, and are always visible on devices without hover. Funnels add a single roving Tab stop; the help-button trade-off above is unchanged. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
