# Paired comparison task cards

**DRAFT.** These cards implement Tasks 1–3 of [INTERNAL_PILOT_PLAN.md](../INTERNAL_PILOT_PLAN.md)
(find scope, review an estimate, explain a change). Each task has two comparable cases:
case `-1` for round 1 and case `-2` for round 2. Answers are in [answer-keys.md](answer-keys.md),
which participants must not see.

Print one card per case. Give it to the participant together with the ready starting
screen; timing starts then (plan, "Prepare comparable tasks and measurements"). The
navigation steps for ScopeΣ are in the plan under each task and in the
[quick start](participant-quick-start.md). The card asks the question and does not
teach the route.

## Which case set to use

| Boundary option | Timed paired cases | Untimed orientation |
|---|---|---|
| A (`«LIVE-PROJECT»`) | Set R, cases R1/R2, prepared at setup | Set S case F-0 |
| B (new real project) | Set R, cases R1/R2, prepared at setup | Set S case F-0 |
| C (synthetic only) | Set S, cases S1/S2, **ScopeΣ time only** | Set S case F-0 |

Set S can also be used by the facilitator for a dry run of timing and grading before
day 1. Set S has no Excel counterpart. Never record a Set S time as an Excel comparison.

## Rules for every card

- Same question, same data state and same required answer in both methods.
- The participant may stop after ten minutes; record the case as incomplete.
- The workbook is opened as a read-only copy. ScopeΣ stays in **View** mode.
- Write the answer on the card or say it aloud for the facilitator to record. Timing
  stops when the participant submits the answer.

---

## Set S — synthetic cases (fully keyed)

Starting screen for every Set S card: the named project selected in the **project switcher**, **Viewing**
mode, **Scope** tab, **Search scope** empty, filters reset, **Expand all**. Task 3 cards
start on the **Baselines** tab as it opens. It preselects the lowest **Snapshot #** as A, the
highest as B and **Expected effort**; the participant still sets all three from the card.

### Case F-0 (untimed familiarization)

> **Project:** DEMO-REVIEW · Calculation review · synthetic example
>
> Work package **Sanitized manual override**. What expected effort is stored, and is it
> calculated or set by hand? If set by hand, what reason is recorded?

### Case T1-S1 — Find scope

> **Project:** DEMO-LINE · Packaging line · synthetic example
>
> Find the work package with code **1.3.4**.
> 1. What are its expected effort and quoted effort, in hours?
> 2. Does it have an estimate, and is any warning shown for it?
> 3. What is the expected effort of the group that directly contains it, and is that
>    group total complete? If it is not complete, why not?

### Case T1-S2 — Find scope

> **Project:** DEMO-LINE · Packaging line · synthetic example
>
> Find the work package with code **1.2.4**.
> 1. What are its expected effort and quoted effort, in hours?
> 2. Does it have an estimate, and is any warning shown for it?
> 3. What is the expected effort of the group that directly contains it, and is that
>    group total complete? If it is not complete, why not?

### Case T2-S1 — Review an estimate

> **Project:** DEMO-REVIEW · Calculation review · synthetic example ·
> **Profile:** Legacy PSP
>
> Work package **Sanitized programming fixed**.
> 1. Which work-package type and size are stored, and what reuse percentage?
> 2. Which calculation component reduces the estimate, and by how many hours?
> 3. What are the expected effort, commercial buffer and quoted effort?
> 4. Is any value overridden by hand? Which model version produced the result?

### Case T2-S2 — Review an estimate

> **Project:** DEMO-REVIEW · Calculation review · synthetic example ·
> **Profile:** Legacy PSP
>
> Work package **Sanitized OPC fixed**.
> 1. Which work-package type and size are stored, and what reuse percentage?
> 2. Which calculation component reduces the estimate, and by how many hours?
> 3. What are the expected effort, commercial buffer and quoted effort?
> 4. Is any value overridden by hand? Which model version produced the result?

### Case T3-S1 — Explain a branch change

> **Project:** DEMO-M5 · Baselines and delta · synthetic example
> **Baseline A:** SYNTHETIC-A (#9) · **Baseline B:** SYNTHETIC-B (#22) ·
> **Metric:** Expected effort · **Branch:** Sanitized group 1
>
> 1. What is the net change of this branch from A to B, in hours?
> 2. Which work packages make up that change, with their signed amounts?
> 3. Which changed work packages in this branch have no effect on this branch's total,
>    and what changed instead?

### Case T3-S2 — Explain a branch change

> **Project:** DEMO-M5 · Baselines and delta · synthetic example
> **Baseline A:** SYNTHETIC-A (#9) · **Baseline B:** SYNTHETIC-B (#22) ·
> **Metric:** Expected effort · **Branch:** Sanitized group 2
>
> 1. What is the net change of this branch from A to B, in hours?
> 2. Which work packages make up that change, with their signed amounts?
> 3. Which of these amounts come from work moving into or out of the branch, rather than
>    from a changed estimate?

Comparability note: both Task 3 cases use the same A/B pair, so in round 2 the
participant already knows the project-level totals. The branch answers differ. Record
this in the notes column. T1-S1 includes an incomplete group total and T1-S2 does not;
record that difference in case complexity as well (plan: "Record … any difference in
case complexity").

---

## Set R — real-project cases (compute at setup)

The domain reviewer fills these cards privately before day 1, using the selection rules
and steps in [answer-keys.md, Set R](answer-keys.md#set-r--real-project-cases-compute-at-setup).
Source row names, codes and values stay in the private pilot folder, not in Git.

Starting screens:

- **ScopeΣ:** as for Set S, with the pilot project selected.
- **Workbook:** the read-only copy open on the work-package table (in the legacy
  workbook, sheet `PSP IS-SW`, table `WPs`), no filters, scrolled to the top.

### Card template T1-R1 / T1-R2 — Find scope

> **Project / workbook:** `«pilot project»` / `«read-only workbook copy»`
>
> Find the work package `«code»` · `«title»`.
> 1. What are its expected effort and quoted effort, in hours?
> 2. Does it have an estimate, and is any warning or missing value shown?
> 3. `«Only if the parent exists in both methods:»` What is the expected effort of the
>    group that directly contains it, and is that total complete?

### Card template T2-R1 / T2-R2 — Review an estimate

> **Project / workbook:** `«pilot project»` / `«read-only workbook copy»` ·
> **Profile:** `«profile»`
>
> Work package `«code»` · `«title»`.
> 1. Which type and size are stored, and `«named input, e.g. reuse percentage»`?
> 2. Which component or input changes the estimate most, and by how many hours?
> 3. What are the expected effort, commercial buffer and quoted effort?
> 4. Is any value overridden by hand, and if so with what reason?

### Card template T3-R1 / T3-R2 — Explain a branch change

> **Project:** `«pilot project»` · **Baseline A:** `«name (#n)»` · **Baseline B:** `«name (#n)»` ·
> **Metric:** `«metric»` · **Branch:** `«branch path»`
>
> 1. What is the net change of this branch from A to B, in hours?
> 2. Which work packages make up that change, with their signed amounts?
> 3. Which changes are moves, renames or overlapping tags rather than added or removed
>    effort?
>
> **Current method:** `«the real earlier/later workbook pair, or "unavailable: ScopeΣ
> time only"»`. With option A this is always unavailable: no workbook represents
> `«BASELINE-B»`.
