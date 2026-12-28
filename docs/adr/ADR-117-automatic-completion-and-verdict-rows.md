# ADR-117 — Progress: automatic completion and verdict rows

**Status** Accepted by the owner on 2026-12-09 (spec #1035,
design interview 2026-12-09; ticket #1041, D-221). Replaces
[ADR-104](ADR-104-project-progress-view.md) decision 2 in so far as completion was entered only, never calculated, and
amends [ADR-115](ADR-115-progress-gantt-status-date.md) decisions 3 and 4. No migration; D-020 holds.

Amended on 2026-12-09 by D-222 / [ADR-118](ADR-118-billing-packages-and-remaining-effort.md): Forecast at finish =
hours spent + remaining effort; the planned × spent ÷ completed formula in the consequences below no longer applies.

## Context

In the final review sessions of 2026-12-09 the project managers found that Complete % appears only where someone typed a
completion into a work package; every other row reads "No completion yet", although hours spent are recorded for most
of them. Every row of the Gantt also carries a Behind / On track verdict, which clutters the plan at levels 2 and 3.

## Decision

1. **Effective completion.** For each work package of the chosen baseline the Progress view uses one effective
   completion:
   - a completion entered by hand (ADR-104 decision 2) wins;
   - otherwise the **calculated completion** = hours spent ÷ the work package's planned hours in the chosen baseline
     (its expected effort, *P* in ADR-104 decision 5) × 100, capped at 100 %;
   - otherwise none: no planned hours, or no hours spent (blank or 0).
   The owner accepts that a work package that has used all its hours but is not finished reads 100 % until someone
   enters a completion by hand.
2. **Used everywhere in Progress.** Rows, phases, tiles, the missing-entry counts and the Completed trend line use the
   effective completion, so rows still add up to their parent and the phase. The trend line takes, on each date, the
   entered completion in force then, or else the calculated completion from the hours spent recorded then.
3. **Nothing calculated is stored.** The calculated completion is derived when Progress is read. Scope, the item
   editor, the details pane, item history, project transfer and the CSV keep showing the entered value only. Estimates,
   baselines, calculators and rollups are unchanged (D-020).
4. **Marked as calculated.** Every row, phase and the Complete tile whose figure includes a calculated completion carry
   the word "calc." with a tooltip and screen-reader text saying how many work packages are calculated and how many
   entered (invariant 20: never colour alone). The calculation notes explain the rule once; the item editor's Completion
   field says that an entry overrides the calculation.
5. **Statuses (amends ADR-115 decision 3).** "No completion yet" now means that no contributing work package has an
   effective completion. **Behind** and **On track** are verdicts and appear only on **phase rows and level 1 rows**.
   Level 2 and level 3 rows show Planned h, Spent h and Complete % with "–" in the Status column (screen-reader text
   "No verdict at this level") where a verdict would be; **Finished**, **Not started**, **Not scheduled**, **No planned
   hours** and **No completion yet** are facts and stay on every row. The headline Behind plan judgement is unchanged.
6. **Missing entries (amends ADR-115 decision 4).** A work package that should have started counts as missing a
   completion only when it has no effective completion; a package with hours spent no longer counts as missing one.

## Consequences

- Forecast at finish (planned × spent ÷ completed) now also uses calculated completion. While a package is within its
  planned hours its calculated completed hours equal its hours spent, so it forecasts its planned hours; the
  remaining-effort rule of D-222 / ADR-118 replaces this formula later.
- The Progress response gains one count per figure set (`completionCalculated`) and one status
  (`NOT_JUDGED`). Only the Progress tab reads it.
- The PM manual, docs/07 and DESIGN notes describe the calculated completion and the verdict rows.

## Alternatives considered

- **Store the calculated value on the work package.** Would duplicate the hours spent and drift from them; not chosen.
- **Calculate against current expected effort.** Progress compares against the chosen baseline everywhere; the
  remaining effort of D-222 uses current expected effort for its own purpose. Not chosen for completion.
- **Keep a verdict on every row.** Rejected by the owner: too much noise at levels 2 and 3.
