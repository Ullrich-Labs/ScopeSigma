# ADR-079 — Read-only calculator version catalogue (F-010) in V0

**Status:** Accepted by owner on 2026-11-08 (D-145). Amends the D-096 pilot-first freeze and the D-143 /
[ADR-078](ADR-078-walkthrough-keyboard-and-editing-shortcuts.md) decision 7 placement of F-010 ("future, not V0")
for the read-only first step only. No schema, migration, calculation, stored-data or write-path change.

## Context

D-143 recorded F-010 (docs/09) as a future plan: a screen listing calculator versions with their inputs, lookups
and publication state, starting read-only. The owner approved the read-only step before a product demonstration on 2026-11-08. V0 was approved on `fe69b66` (D-144); this adds a read-only
view to the released V0 under the standing ship rule (D-093).

Calculator definitions are global, not per project (`calculation_model_families` / `calculation_model_versions`,
`lookup_sets` / `lookup_set_versions` / `lookup_entries`), immutable after publication by database triggers
(migration 0002) and provisioned idempotently on project creation (ADR-070). Today the only list of calculators is
inside the Edit-mode editing snapshot, which hides lookup entries, RETIRED lookup versions and historical models
not used by an estimate.

## Decision

1. **One read-only view.** A fifth workspace tab, **Calculators**, after Plan. It lists every stored calculator
   version (family name, version, publication state, whether it is offered for new estimates, published by/at)
   and, for the selected version, its inputs, output components, rounding, implementation reference and the lookup
   tables it uses, including each lookup version's publication state and entries. Lookup tables are also listed on
   their own.
2. **Read-only only.** No control creates, edits, publishes, retires or copies a calculator, formula or lookup.
   No inert placeholder controls for those actions (definition of done). Creating or changing a formula still needs a
   separate, versioned decision (invariant 16, F-010 in docs/09).
3. **Data path.** One additive read-only route `GET /api/projects/{projectId}/calculators` served by an application
   query service, returning stored definitions as they are (no recalculation, no normalisation that hides a stored
   difference). "Offered for new estimates" uses the existing managed-definition admission rule
   (`requireManagedModel`), so the catalogue and the estimate editor agree. The only project-scoped value is a count
   of this project's current estimates that use each version (project-isolated read). No change to existing routes
   or contracts.
4. **Shell behaviour.** Like Baselines and Plan, the tab is read-only: it pauses Edit mode (D-100), renders no
   docked details pane and keeps the user's Edit choice for the return to Scope or Estimates. No new global
   keyboard shortcut; the tab, list rows and sections are fully keyboard reachable. Publication state is shown as
   text, never by colour alone (invariant 20).
5. **Design** follows docs/DESIGN.md, `docs/design-system/` and the UI spec; Opus designs, Sol implements the approved
   design, dual review as a release integration (D-136/D-138).

## Consequences

- F-010's read-only step moves from future plans to V0 (docs/09, 00 amendment list, UI spec section "Calculators view").
  Later F-010 steps (comparison between versions, authoring, publishing) stay future and need their own decision.
- No migration: image rollback to `fe69b66` restores the previous UI with no data change.
- Operator guide and quick start do not yet show the tab; the operator-guide recapture is a follow-up, not part of D9.
- The demo instance is rebuilt on the deployed revision; the demo-workstation fallback stays on `fe69b66` without the tab.
