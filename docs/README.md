# Documentation index

Start with [the development handoff](DEVELOPMENT_HANDOFF.md) for current work and
[00 — Authority and V0 Scope](00_AUTHORITY_AND_V0_SCOPE.md) for what governs the product.
The numbered documents keep their paths; topic folders hold everything else.

## Numbered authority documents

Product

- [00 — Authority and V0 Scope](00_AUTHORITY_AND_V0_SCOPE.md): source hierarchy and frozen V0 scope.
- [01 — Product Context](01_PRODUCT_CONTEXT.md): problem, users and outcomes.
- [12 — User Evidence and Input Checklist](12_USER_INPUT_CHECKLIST.md): evidence the owner supplies.

Architecture and domain

- [03 — Technical Architecture](03_ARCHITECTURE.md): runtime, layers and technology choices.
- [04 — V0 Domain and Data Model](04_DOMAIN_MODEL.md): entities, revisions and invariants.
- [05 — V0 Estimation Engine](05_ESTIMATION_ENGINE.md): calculators, traces and versioning.
- [06 — Versioning, Baselines, and Delta Analysis](06_VERSIONING_AND_DELTA.md): baselines and explained differences.
- [07 — V0 UI and UX Specification](07_UI_UX_SPEC.md): screens, interaction and accessibility.
- [08 — Legacy Import and Excel Parity](08_IMPORT_AND_EXCEL_PARITY.md): workbook import retired (D-167); historical profiles and parity evidence.
- [14 — Implemented Repository Architecture](14_REPOSITORY_ARCHITECTURE.md): folders, modules and commands as built.

Decisions

- [02 — Consolidated Decision Register](02_DECISION_REGISTER.md): every decision (D-nnn) with its ADR.

Delivery, testing and operations

- [09 — V0 Implementation Project Plan](09_PROJECT_PLAN.md): milestones and their acceptance.
- [10 — Testing and V0 Acceptance](10_TESTING_AND_ACCEPTANCE.md): gates, test suites and acceptance evidence.
- [11 — Operations, Backup, and Security](11_OPERATIONS_BACKUP_AND_SECURITY.md): deploy, backup, restore and security.
- [13 — References and Source Hierarchy](13_REFERENCES.md): reference material and precedence.
- [15 — Delivery and Pilot Controls](15_DELIVERY_AND_PILOT_CONTROLS.md): release, pilot and investment boundaries.

## Other top-level documents

- [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md): current state, open work and how to start a task.
- [DESIGN.md](DESIGN.md): derived application design rules.
- [PRODUCT.md](PRODUCT.md): derived product context for design work.
- [Calculator development](CALCULATOR_DEVELOPMENT.md) explains how to add a maintained calculator type.

## Folders

- [adr/](adr/): architecture decision records, one per decision.
- [agents/](agents/spec-driven-workflow.md): agent rules: spec gate, tickets, pull requests, issue tracker, labels.
- [design-system/](design-system/): tokens, component guidelines and icons (with [DESIGN.md](DESIGN.md)).
- [templates/](templates/): import, project-transfer and pilot measurement templates.
- [operations/](operations/): isolated development environments, backup policy, the internal pilot plan and the
  runbooks: [RECOVERY_RUNBOOK.md](operations/RECOVERY_RUNBOOK.md) (recovery procedures; its shell blocks run in the
  recovery tests) and [PILOT_RUNBOOK.md](operations/PILOT_RUNBOOK.md) (pilot candidate operation and checks; shell
  blocks tested).
- [Entra sign-in go-live](operations/SIGN_IN_GO_LIVE.md) — cutover, rollback rehearsal and owner checklist.
- [operations/pilot/](operations/pilot/README.md): pilot preparation and acceptance packs, checklists and result sheets
  (tests read files here).
- [Manual library](manuals/index.html) (HTML, offline, with A4 PDFs; [sources and build](manuals/README.md)): quick start,
  project manager manual, guided tour, calculators and allocation, known limitations and installation.
- [User guides](user-guides/): guided tour behaviour notes, operator guide and synthetic demo materials.
- [assets/readme/](assets/readme/capture/README.md): README screenshots (synthetic data) and their repeatable capture script.
- [help/](help/CALCULATOR_AND_ALLOCATION_HELP.md): pointer to the calculator and allocation manual.
- Published calculator contracts and the synthetic regression suite document maintained import behavior; source mapping evidence is private.
- [planning/](planning/README.md): open plans and drafts, approved designs of shipped behaviour that other documents
  cite ([F-010 Calculators view](planning/F010_CALCULATOR_CATALOGUE.md), [V0 keyboard and mode](planning/V0_KEYBOARD_AND_MODE.md)),
  and the retired backlog snapshot.
- [promotion/](promotion/2026-11/README.md): 2026-11 posters and manual with their claim tables.
- [reference/](reference/ORIGINAL_CONCEPT_BRIEF.md): the original concept brief (non-authoritative background).
- [archive/](archive/): superseded milestone guides (including the
  [M6 user test guide](archive/M6_USER_TEST_GUIDE.md), whose steps a browser test still follows), finished plans and
  other historical documents, such as the [original implementation specification](archive/ORIGINAL_SPEC_README.md) that
  the first README replaced.

Files removed from `main` in the 2026-11 cleanup remain in the tag
`archive/pre-cleanup-2026-11`; see [reports/README.md](../reports/README.md) for how to read them.

Historical delivery records and structured evidence are consolidated under
logs/; MOVED.tsv traces original paths.
Runtime verification output continues under `reports/`. New records are appended to the private operating record as described in
New records (D-157).
