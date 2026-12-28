# UI slice pre-flight and review checklist (D-137 redesign)

Living checklist named by AGENTS.md (UI design ownership). Restored from the 2026-11-05 record
`reports/delivery/2026-11-05/ui-redesign/ui-review-checklist.md` (#43, D-157); the dated original
stays in the 2026-11 delivery log.
Update this file, not the log, when the checklist changes.

Workers complete this before reporting a slice as done. Reviewers check the same list. It was derived from the findings that kept recurring across slices 0–13 (see the review comparisons in the 2026-11 delivery log).

## Focus and keyboard

- Focus returns to a visible, usable control:
  - after close, cancel, save and Discard;
  - when the launcher is hidden (full-width view), removed (row virtualised, sub-tab switched) or disabled during a refresh.
- Use the shared helpers: `focus-return.ts` and `focus-after-layout.ts`.
- Focus is never stolen from a user who moved on. No focus moves happen on renders the user did not cause.
- Escape priority is: field help, then menu or confirmation, then editor cancel, then pane close.
  - No capture listener may pre-empt a more specific one. Check this explicitly with the guided tour.
- F6 regions are complete: app bar, tabs, message stack, toolbar, grid/content, pane, status bar.
  - New content areas register their region.
- Roving Tab stops do not break the existing ones: D-092 resizers, header help, funnels.
- Focused controls are never obscured (WCAG 2.4.11):
  - not under sticky footers or pinned columns;
  - use scroll padding and scroll margin where needed.

## Announcements and semantics

- Status and warning messages are announced through a persistent live region. Its announced text contains no button labels.
- Disabled controls that carry a reason are focusable (`aria-disabled`) or show the reason visibly. Never rely on a screen-reader-only text on a natively disabled button.
- Colour never carries meaning alone (invariant 20). Stripes, bars and tints only repeat text that is already shown.

## Contrast

- Text is at least 4.5:1 against every surface it sits on: tints, selected rows, message bars, the amber bar.
- Non-text controls and focus indicators are at least 3:1 at rest, not only on hover or focus. This covers resize handles, splitters, scroll thumbs, borders and focus rings.
- Check both themes.

## Layout

- Check 1440×900 and 1280×720, light and dark. If shell or pane layout changes, also check 640×360 and around 700–900 px.
- Grid budget is at least 120 px of body at 1280×720 in Edit mode with several messages showing at the same time.
- Nothing truncates to meaningless fragments. A `title` attribute is not a substitute for visible text.
- Owner-approved behaviour stays exactly as approved unless the owner decides otherwise:
  - D-133/D-134 numeric entry and the 720 px estimate editor;
  - D-135 fixed header and footer;
  - the original wordmark.

## State and data safety (pane and editors)

- Every pane activity marks the pane presented. Drafts survive resize and full-width transitions.
- Late completions check session ownership before they change selection, the working Change Set or the pane.
- Prior pane visibility is restored on every way a session ends, using `{open, presented}`.
- Busy and unknown-outcome rules apply on every close path: ×, Back to grid, Escape and the footer.

## Tests and evidence

- Tests assert behaviour, not presence:
  - exact values and real scroll movement;
  - focus targets checked with real keyboard and pointer input, not dispatched events behind modals.
- Every spec, tour step, guide text and pilot or operator script affected by the slice is updated within the slice.
- The slice record claims only what the evidence shows: exact tested revisions, logs attached, and the actual width/theme matrix described accurately.
- Departures from ADR-075, ADR-073 or ADR-074, or from the mocks, are flagged as deviations, never as "unspecified detail".
