# Product

<!-- impeccable:product-schema 1 -->

Design-context summary for ScopeΣ (ASCII: ScopeSigma; formerly ScopeDelta), written with the owner on 2026-11-08. It is derived
from the implementation authority ([AGENTS.md](../AGENTS.md), `docs/00_AUTHORITY_AND_V0_SCOPE.md` and the
other top-level `docs/` files). It is not itself an authority: where it disagrees with
those documents, they win and this file must be corrected.

## Platform

web

## Users

The primary V0 users ([01_PRODUCT_CONTEXT.md](01_PRODUCT_CONTEXT.md)) are:

- technical lead;
- discipline lead;
- project manager or controller;
- estimator reviewing the calculation basis;
- engineer maintaining a work package.

They work on custom machinery and industrial automation projects. Today their scope and
effort live in Excel PSP/WBS workbooks. Their job is to maintain scope and estimates,
issue versions, and answer questions like this one with traceable evidence:

> “The customer-visible branch increased by 2,000 hours. What was added, removed, moved,
> or recalculated, and what were the major numerical drivers?”

Production-grade customer access and commercial-role authorization are future scope.

## Product Purpose

ScopeΣ is a database-backed, multi-project web application for engineering scope,
effort estimation, version control and baseline comparison. V0 thesis: “Create a useful
engineering scope and estimation workspace, store project states as coherent immutable
baselines, and explain numerical differences through exact work-package contributions.”

V0 exists to prove two things:

1. scope and estimates can be calculated transparently, with reproducible published
   model versions;
2. two issued project versions can be stored as coherent immutable baselines and compared
   reliably at work-package, hierarchy, phase and project level.

Success means the delta question above is answered from stored revisions, exactly, with no
one rebuilding workbook history by hand. V0 is not an enterprise project-controls platform.

## Positioning

Owner-confirmed: two issued estimates become immutable whole-project baselines, and
B − A is explained exactly by signed work-package contributions. Each estimate stores its
inputs, calculator version, lookup versions and rounding decisions. A copied workbook keeps
the numbers but loses this explanation.

## Operating Context

- ScopeΣ is the owner's own, independently developed work.
- Today's process: Excel PSP/WBS workbooks with lookup tables, formulas, Power Query
  steps, phase sheets, manually kept versions and separate customer summaries.
- Workflow: create or select a project, then enter the scope in the app or import a ScopeΣ
  project file (the legacy workbook import is retired, D-167). Inspect the hierarchy and calculation trace, then
  create baseline A. Edit or refresh to the next state, create baseline B, and compare
  by branch, work package, component, phase, resource or Change Set. Share the
  customer-ready Baseline/Delta report as PDF or XLSX.
- Runtime: internal releases (current release `v0.5.0`; the live label is in About) on the owner's Dell Linux host, served to a trusted LAN
  and an approved private Tailscale network. Only Chromium browsers are verified; Windows
  and macOS hosts are not.
- Pilot status: the owner approved V0 on 2026-11-08 (D-144) and reported on 2026-11-11 that
  the pilot phase was approved, starting with release v0.1.0 (D-154). The pilot project,
  participants and dates are still to be named, and the bounded authorization page is unsigned.

## Capabilities and Constraints

V0 scope is frozen (pilot-first freeze, D-096); presentation and polish change only
through named owner decisions in the [decision register](02_DECISION_REGISTER.md).

V0 supports:

- multiple projects in one application and one database;
- a versioned scope hierarchy: groups are pure rollups, and work packages are leaves with
  at most one direct estimate;
- named, versioned calculation profiles, including the maintained legacy profile and
  direct hours;
- normalized phases with explicit phase allocations;
- phase-scoped, multi-resource FTE demand, where 20% = 0.2 FTE and totals may exceed 100%;
- immutable whole-project baselines and baseline-to-baseline delta analysis;
- Scope, Estimates, Baselines and Plan views;
- single-item edits with conflict detection: a stale edit is refused, never silently
  overwritten;
- Change Sets: every material change carries a reason and a named attribution;
- refresh import into an existing project, plus project export and import;
- hiding projects, and a password-gated, backup-first super-admin purge of a hidden project;
- backup, restore and human-readable reports.

Terminology: Scope Tree, PSP/WBS code, Group, Work Package, Estimate, Estimate Revision,
Calculation Profile, Phase, Phase Allocation, Change Set, Baseline, Delta Analysis.
Expected effort, contingency, commercial buffer, quoted effort and actual effort are
separate concepts. Actual effort is recorded per work package as one running total (D-168).
The read-only Progress view compares it with the expected effort in a chosen baseline (D-200).
Actual effort and completion stay separate from estimates and calculators.

separate concepts. Actual effort is recorded per work package as one running total for later
analysis (D-168); it never feeds estimates or calculators, and the application shows no
estimate-versus-actual comparison outside the read-only Progress view (D-020, D-200).

Never claim or depict:

- authentication or security: names are attribution labels, not logins, and the
  View/Edit switch prevents accidental edits but is not authorization;
- parity with the original Excel workbook: that comparison is pending and is accepted as
  a stated V0 limitation (B-4, D-141);
- hard deletion inside a project: removal is terminal retirement;
- future features as working: control or allocation-envelope estimates, change-impact
  assessment, actual-hours feedback into calculators, Microsoft Entra ID or per-project authorization,

  assessment, actual-hours feedback into calculators or estimate-versus-actual comparisons outside the Progress view, Microsoft Entra ID or per-project authorization,
  SharePoint, ERP or Microsoft Project integration, a connection to Jira (the Jira export is
  instructions for Rovo, D-198), offer generation, AI-assisted
  explanation.

Never print the internal address (the LAN host name or the Tailscale URL) in collateral.

## Brand Commitments

- Name: ScopeΣ, without a byline or maker label anywhere (D-162 amends D-150).
  Keep both on all material.
- Voice: plain language (D-111). No buzzwords; short text that leads with visuals.
- No generated imagery (owner, 2026-11).
- Label illustrative values as illustrative.

## Evidence on Hand

- Synthetic project DEMO-M5: baseline A 321.5 h → B 419.0 h, +97.5 h (+20 new, −15
  removed, +62.5 changed inputs, +31.25 several changes, −1.25 manual).
  [delta-example.png](user-guides/operator-testing/screenshots/delta-example.png); builder
  `src/application/synthetic-delta-workspace.ts`.
- 55 operator-guide screenshots of the current runtime, using small guided-tour data:
  [docs/user-guides/operator-testing/screenshots/](user-guides/operator-testing/screenshots/).
- Test evidence: deployed revision `376cc7e` passed 3,262 unit and integration tests,
  342 browser tests and 110 recovery tests
  (gate record).
- Collateral drafts: [docs/promotion/2026-11/](promotion/2026-11/README.md).
- Absent, so never fabricate: pilot results, customers, testimonials, real project data,
  time-saving figures and benchmarks.
- Superseded: the earlier flyers (`public/scope-sigma-flyer.html`,
  `public/scope-sigma-technical-flyer.html`, historical technical collateral (not distributed))
  use generated imagery and Excel-verification wording. Do not reuse their claims or images.

## Product Principles

1. Explain, don't just total: every number traces to work packages, calculation
   components and stored inputs.
2. History is evidence: revisions and baselines are immutable, and nothing is silently
   overwritten or rebuilt from memory.
3. Exact over approximate: decimal arithmetic, stored rounding decisions, and
   contributions that reconcile exactly.
4. Claim only what is verified: state V0 limits plainly and label illustrative values.
5. Prevent accidents without pretending to secure: View mode by default, conflicts caught,
   every change attributed.

## Accessibility & Inclusion

Colour never carries meaning alone (invariant 20). App defects are checked against WCAG 2.2
AA as a regression check (ADR-064). This is not a conformance claim: the product makes no
accessibility certification statement, so collateral must not make one either.

Report a bug opens a prefilled GitHub issue in a new tab with the reporter's own GitHub account
(D-170). Only app version/revision, current view, browser family/major and window size are added;
no project data or profile name. The dialog also offers an optional diagnosis JSONL download
that the reporter may attach on GitHub. The server never files the issue and needs no token.
