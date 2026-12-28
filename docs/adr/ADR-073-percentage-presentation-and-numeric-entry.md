# ADR-073 — Percentage presentation and restricted numeric entry

Status: Accepted by the owner on 2026-11-05. Decision D-133.
Amends D-096 for this specific pre-pilot usability change. Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

## Decision

1. Show commercial buffer as a percentage with a fixed `%` suffix: `10 %` represents
   the existing stored rate `0.1`. Use exact decimal conversion. New/changed buffer
   entries allow at most three integer digits and four fractional digits, using `.`.
   Four percentage decimals preserve the published six-decimal rate precision exactly.
2. Apply numeric character restrictions to every numeric-only editor control. Retain
   field-specific magnitude and precision: hours, duration and calculator decimals use
   their existing limits; positions remain integers; staffing can exceed 100% and is
   not subject to the commercial-buffer three-digit cap. Mixed symbolic size/hour
   input retains supported size codes.
3. Reject invalid typing/paste edits as a whole with immediate accessible explanation;
   do not remove characters or convert commas, exponents, signs or whitespace into a
   different value. Permit deletion and unfinished decimal drafts, but block preview
   and saving until the entry is complete. Blank/unknown and zero stay distinct.
4. Existing saved values remain exact. An unchanged saved commercial rate outside the
   new entry limit can be retained and displayed faithfully; changing it requires the
   new entry format. Do not round, clamp, migrate or rewrite historical revisions.
5. Human-facing buffer readback/help uses percentages. Machine API/import/export
   contracts and raw technical evidence retain decimal rates with their existing
   meaning. Do not alter published calculator versions, formulas, schema or baseline
   content. Server-side validation remains authoritative.

## Authorization and consequences

The owner selected both recommended alternatives explicitly: restrict characters
rather than impose a global three-digit cap, and permit fractional percentages with
three digits before the point. This preserves the tested 4800-minute phase duration.
The previous S1.3 result (40 expected / 0 contingency / 4 buffer / 44 quoted hours)
remains correct; it should reopen with `10 %`. Numeric controls gain immediate feedback
and retain keyboard navigation, selection, copy/paste and accessibility. No migration,
new dependency, pilot launch or final V0 acceptance follows from this decision.

## Owner-requested refinement — 2026-11-05 (D-134)

After passing the percentage retest, the owner requested a persistent estimate footer
(Validate calculation, Cancel, Save estimate, same action spacing), narrower controls
and dialog, and two-decimal defaults with necessary exceptions. The requested design
was delegated to Claude Opus 5.5 Medium; see the delivery design proposal.

Adopt a 720 CSS-pixel estimate dialog, content-appropriate control widths and a fixed
footer. Preserve native form validation, stale-preview guards, cancellation protection,
keyboard focus and access to preview results. Other modal widths/layouts stay unchanged.

New ordinary estimate numbers and phase duration entries allow two fractional digits;
commercial percentage becomes three integer/two fractional digits. Saved values outside
the new precision remain exact and retainable unchanged. Mixed size/hour input keeps
size codes, with two-decimal validation for changed numeric hours. Staffing remains
seven integer/two fractional percentage digits; positions stay integers.

Allocation hours retain up to six fractional digits as the explicit precision exception:
immutable calculators and imported estimates can require exact fractional totals. Unlike
the proposed dynamic limit, this does not make running Preview depend on first clearing
an allocation precision error. All allocation sums must still reconcile exactly.

Estimate-dialog read-only hours have at least two decimals, retaining extra nonzero
decimals rather than rounding a result or remainder. Editable saved values remain
unpadded. Workspace/report formatting, machine contracts, published calculators and
stored history are unchanged. No migration or dependency change. This scoped D-096
amendment is authorized by the owner's request and allowed precision exceptions.

## Amendment 2026-11-05 — D-137 / ADR-075

The estimate editor moves from a modal into the docked details pane (D-137 departure D4). The 720 px content cap, control widths, help and error columns, percentage buffer entry, numeric filtering, limits and precision rules are unchanged. When 720 px plus padding does not fit beside the grid minimum, the editor opens as a full-width in-layout view ("Back to grid") with the same capped layout (D1). The pane host ships in redesign release R2. The owner repeats the D-134 checks in the pane after R4, in the impact matrix's resume order. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
