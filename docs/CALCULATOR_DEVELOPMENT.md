# Add a maintained calculator type

A maintained type is a versioned engine shipped in code. Use this checklist for
a type approved under [ADR-006](adr/ADR-006-versioned-calculators.md) and
[ADR-100](adr/ADR-100-pert-calculator-and-calculator-type-extension.md).
Installation-wide configured calculators use the existing component build-up engine
and its worked-example publication workflow. See [ADR-088](adr/ADR-088-installation-wide-configured-calculators.md).

1. **Engine and identity.** Give the type a stable family key and an explicit
   version. Add a pure TypeScript module under
   [calculators/versions](../src/domain/calculators/versions) and dispatch by
   family and version in [the registry](../src/domain/calculators/registry.ts).
   Direct Hours is the simplest example. Keep existing version dispatch, formulas,
   lookup values and rounding intact so saved revisions remain reproducible.
2. **Inputs and publication.** Validate the engine's inputs with a versioned Zod
   schema. Bound decimal precision, ranges and list lengths, and store the
   normalized inputs needed to replay the result. Register the name, version,
   implementation reference, component and allocation-target manifest, rounding
   manifest and committed JSON input schema in `managedModels`. Freeze the
   published JSON artifact so a Zod upgrade cannot change it. Publish the definition
   through the shared bootstrap in
   [legacy-definitions.ts](../src/application/legacy-definitions.ts), which also
   checks published artifacts before admitting them for use.
3. **Storage and preview.** Return the shared
   [calculation result](../src/domain/calculators/types.ts) using decimal arithmetic.
   Reconcile each metric with its stored components and keep expected effort,
   contingency, commercial buffer and quoted effort explicit. Fit hours into
   `numeric(18,6)` before writing and record rounding, warnings, override
   provenance and enough trace to explain the result. Declare allocation targets
   with stable keys and use
   [estimate validation](../src/domain/estimation/validate-estimate.ts).
   [Managed calculation](../src/application/managed-calculation.ts) is the server
   path for preview and commit. It validates exact model and lookup references
   and rejects submitted calculation evidence that differs from server output.
4. **Replay and parity.** Run the engine against its own stored inputs and
   compare the entire result. The
   [database parity checker](../src/application/recalculation-parity.ts) replays
   each revision by its stored family and version, including superseded
   revisions, and compares persisted outputs, trace, components and lookup
   evidence. Check its artifact and error classification for the new version.
   Run `pnpm db:recalc-parity` against a synthetic test database with saved
   estimates. Preserve the existing
   [storage and replay cases](../src/domain/calculators/storage-contract.test.ts)
   and [synthetic regression results](../src/domain/calculators/synthetic-regression.test.ts).
5. **Project transfer.** If the type is approved for transfer, add its strict
   input variant in [the transfer contract](../src/contracts/project-transfer.ts),
   raise the transfer minor version and refuse the new model in files of earlier
   versions (ADR-108 added 1.5), regenerate the published schema with
   `pnpm transfer:schema`, and add an explicit saved-input projection in
   [export mapping](../src/application/project-export-mapping.ts). Extend the
   [shared estimate resolver](../src/domain/project-transfer/analyze.ts) with
   the family's current version and allocation target. Update the managed-model
   and lookup mappings in
   [import](../src/application/project-import-service.ts) and
   [refresh writes](../src/application/project-refresh-write.ts). Check
   [refresh planning](../src/domain/project-refresh/plan.ts) for version handling.
   Unchanged refresh inputs and allocations keep the stored estimate. Changes
   that require recalculation use the admitted version and disclose differences
   in preview before commit. Configured calculator definitions are preserved
   through whole-installation backups.
6. **Catalogue and editor.** The
   [catalogue query](../src/application/calculator-catalogue-queries.ts) reads
   the published manifests and shares model admission with
   [the editing snapshot](../src/application/editing-queries.ts). Verify the
   published version is offered, its name and metadata are readable, and it lists
   exactly the lookups it uses. Today only the Legacy PSP family gets its
   implementation-declared lookups before the first estimate is saved (catalogue
   query and editing snapshot); a new family that uses lookups must add its own
   branch there, and should be tested before any estimate exists, not only
   after stored lookup pins appear. Also extend the expected-lookup check in
   [managed calculation](../src/application/managed-calculation.ts): it accepts
   lookup references only for Legacy PSP, so preview and commit reject a new
   family's lookup references until it names them. Add an explicit branch for input controls and
   defaults in the [estimate editor](../src/features/editing/estimate-editor.tsx).
   Verify model switching, preview, allocations and the stored breakdown and
   trace in the Calculation tab.
7. **Tests.** Use independently calculated examples and cover invalid inputs,
   precision limits, rounding and allocation reconciliation at the domain level.
   Exercise publication and admission on a
   [fresh installation](../src/application/fresh-server-calculators.integration.test.ts),
   and extend [transfer round-trip](../src/application/project-transfer-roundtrip.integration.test.ts)
   and refresh coverage for admitted types. Add a browser workflow that saves
   an estimate, reloads the project and reads the result and trace. The
   [configured authoring spec](../tests/e2e/configured-calculators.spec.ts)
   demonstrates that readback. Run the repository gate before review.
