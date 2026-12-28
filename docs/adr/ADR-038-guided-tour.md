# ADR-038 — In-app guided tour on fresh practice projects

Status: Accepted by the user on 2026-10-14. Decision: D-077. Amended 2026-10-31 by D-102/D-103 / [ADR-049](ADR-049-hidden-projects-and-super-admin-project-purge.md): practice projects are created hidden from the project list and can be removed by the super-admin purge. Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

## Context

The owner wants a click-through onboarding that runs on the real application and
doubles as a personal acceptance walkthrough and later pilot onboarding. V0 has no
hard deletion and no project archive operation, so any tour that writes must not
touch real projects.

## Decision

Add a **Guided tour** to the existing application:

- **Practice project per run.** Starting a tour creates a new, clearly labelled
  synthetic practice project (`TOUR-<UTC timestamp>`) through the existing
  application services (same seeding as the M6 editing example plus one start
  baseline). It is a normal V0 project: immutable history, no deletion, listed in
  the project selector. Real projects are never written by the tour.
- **Real clicks.** Action steps highlight the real control and advance only when
  the user performs the action or the expected application state appears.
  Explanation steps use **Next**. Users can go back, skip a step (recorded as
  skipped) or exit at any time.
- **Five use cases:** find and inspect scope/history; edit and save an estimate;
  record staffing (FTE) on a work package; create a second baseline and review the
  delta; open the backup download dialog (capture optional).
- **One step definition.** Steps live in one typed module consumed by the overlay
  and by a Playwright spec that runs the same steps at 1440 × 900 and 1280 × 720.
- **Run record.** At the end the user can download a JSON record (steps completed/
  skipped, timings, practice project code, application revision). It is user
  evidence, not automated verification, and is not stored on the server.

## Constraints

No new runtime dependency, database migration, calculation change or authorization
claim. Tour state is client-side (sessionStorage). The overlay is keyboard
accessible, announces steps, and never conveys meaning by color alone. View/Edit
mode, conflict, validation and project write protocols are unchanged; the tour
uses the same route handlers as manual use.

## Consequences

Each run leaves one practice project in the list (no V0 archive/delete). Practice
projects are labelled and excluded from nothing else; a future archive feature
would need its own decision. The tour does not replace automated tests,
original-source validation, pilot authorization or release acceptance.

## Amendment 2026-11-05 — D-137 / ADR-075

Tour steps reach their controls through the new menus (Help → Guided tour, Settings → Download backup, avatar → Your name, project switcher) and the docked details pane; the step runner opens a menu when the outlined control is inside it. Starting or resuming the tour is a guarded transition when an editor holds unsaved work. The `practice-scope` anchor moves from the sr-only heading to the grid region. Practice projects, the five use cases, the run record and the shared step definition are unchanged. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
