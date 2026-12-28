# 01 — Product Context

## Product

**ScopeΣ**

ScopeΣ is a web application for engineering scope, effort estimation, version control, and baseline comparison in custom machinery and industrial automation projects.

## Problem being solved

The existing process uses Excel PSP/WBS workbooks, lookup tables, formulas, Power Query transformations, phase sheets, manually maintained versions, and separate customer summaries. The system works, but it is fragile and difficult to review:

- important relationships depend on text, worksheet layout, and formulas;
- formulas and lookup references can fail silently;
- large sheets require hiding columns and horizontal scrolling;
- different departments calculate effort differently;
- a work package may distribute effort across several phases;
- issued versions are difficult to compare reliably;
- customer-visible level-two totals can change by thousands of hours while the explanation is buried several levels lower;
- multiple engineers cannot safely edit one workbook at the same time;
- current and historical values are difficult to distinguish.

## V0 user problem

A project engineer or technical lead must be able to answer:

> “The customer-visible branch increased by 2,000 hours. What was added, removed, moved, or recalculated, and what were the major numerical drivers?”

The answer must be traceable to exact work packages and calculation components.

## Primary V0 users

- technical lead;
- discipline lead;
- project manager/controller;
- estimator reviewing the calculation basis;
- engineer maintaining a work package.

Production-grade customer access and commercial-role authorization are future scope.

## V0 workflow

1. Create or select a project.
2. Populate a project through supported application commands or an explicitly reviewed import.
3. Inspect the hierarchy and calculation trace.
4. Validate calculation outputs and, when the original workbook is available, compare against the chosen reference profile and explain differences.
5. Create an immutable baseline.
6. Import or edit the next project state.
7. Create a second baseline.
8. Compare the baselines by project, hierarchy branch, work package, component, phase, tag, machine, and Change Set.
9. Produce a human-readable Baseline/Delta Report.

## Product terminology

| Term | Meaning in ScopeΣ |
|---|---|
| Scope Tree | The hierarchical engineering scope model |
| PSP/WBS code | Human-readable, versioned outline code such as `01.02.03.04` |
| Group | Structural hierarchy node; no direct V0 estimate |
| Work Package | Leaf scope item that may own one direct estimate |
| Estimate | Stable identity for the calculation attached to a work package |
| Estimate Revision | Immutable inputs, model/lookup provenance, components, totals, trace, and allocations |
| Calculation Profile | Named calculator such as Legacy PSP Estimator or Direct Hours |
| Phase | Versioned project phase imported or entered separately from the scope tree |
| Phase Allocation | Explicit allocation of a calculation component to a phase revision |
| Change Set | A coherent group of revisions with reason and attribution |
| Baseline | Immutable whole-project snapshot of exact revisions |
| Delta Analysis | Comparison between two baselines |
| Scope tab | Minimal operational scope grid |
| Estimates tab | Cross-item view of calculator inputs, components, and results |

## Display numbering

Existing hierarchical numbers are retained for continuity and exports, but they are not identities and do not define relationships. ScopeΣ stores separately:

- stable UUID;
- parent UUID;
- hidden sort order;
- versioned outline code;
- versioned title.

Renumbering therefore does not turn an existing item into a new item.

## Tags and dimensions

A work package may carry several controlled tags. Tags support feature and option summaries, but are not assumed to prove that every tagged hour is removable.

Project dimensions support structured values such as:

- Machine 1 / Machine 2;
- production line;
- product variant;
- site.

The initial required dimension is determined from the supplied workbook. `Machine` is expected but must not be hard-coded into the core schema.

## Future product direction, not V0

After V0 is proven on real data, the product may add:

- high-level/control/allocation-envelope estimates;
- guided change-impact assessment;
- actual-hours feedback into estimates and historical calibration (recording one actual-effort
  total per work package is in scope since D-168);
- improved probabilistic estimation;
- Microsoft Entra ID and per-project authorization;
- SharePoint document integration;
- Jira/ERP/time integrations beyond the Jira export package (D-198) and reading logged effort from a Jira issue CSV (D-201);
- guided phase import from Microsoft Project exports;
- offer/change-order generation;
- AI-assisted retrieval and explanation.

None of these may delay the Excel-parity and baseline-delta proof.
