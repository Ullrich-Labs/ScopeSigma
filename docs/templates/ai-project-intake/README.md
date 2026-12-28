# ScopeΣ project transfer (format 1.8)

One JSON format carries an exported project's current working state or an AI draft for a
new project. Decimal quantities are strings so their values stay exact.

| File | Purpose |
|---|---|
| [AI_PROJECT_INTAKE_SPEC.md](AI_PROJECT_INTAKE_SPEC.md) | Give to an AI model to discuss scope and produce a draft. |
| [scopesigma-project-transfer.schema.json](scopesigma-project-transfer.schema.json) | Generated JSON Schema 2020-12; regenerate with `pnpm transfer:schema`. |
| [example-project-transfer.json](example-project-transfer.json) | Synthetic 1.6 draft, including `changeSet` and legacy `PERCENT` allocations. |
| [example-project-intake-1.0.json](example-project-intake-1.0.json) | Unchanged compatibility fixture for older AI drafts. |

Use Export beside the project title in View or Edit mode. It downloads
`<code>-seq<sequence>.scopesigma.json`: vocabulary, phases, active scope, estimate inputs,
stored results, phase hours and resource requirements from one coherent snapshot.
Current exports omit removed phases.
It excludes history, baselines, change sets, users and the hidden flag. Unsaved edits are
not included. Hidden projects can be exported. The file can be given to an AI model or
used as the basis of a new project; it is not a database recovery backup.

**Import project** previews the document without writes, requires acknowledgement of warnings
and calculation differences plus a Change Set reason, then creates an independent new project
in one atomic commit. **Refresh from file** is the separate action for an existing project.
AI drafts should include `changeSet`; exports omit it so the user supplies one. `PERCENT`
allocations convert once to hours with the spec's largest-remainder rule. Exports contain `HOURS`.

## Updating an existing project

Start from the latest export. Keep `source`, `project.code` and every existing scope/phase ref
unchanged. Edit with code or a structured tool so no item is accidentally omitted: omitted
scope is retired permanently. Never delete phases or change an item's type. Give confirmed new
items and phases `new-<slug>` refs; avoid a single letter followed by a hyphen and hex digits.
When changing estimate inputs, remove `calculated` and `calculatorVersion` and provide `PERCENT`
rows totalling 100. ScopeΣ calculates and converts them. An omitted version with unchanged
inputs preserves the stored estimate and version.

If a workbook row might match an existing item, the assistant must list it and ask the person
to confirm “same item” or “new item” before writing the file. Keep the ref for the same item;
record confirmed new items in `reviewNotes`. Title and outline code never establish identity.
Use **Refresh from file** in Edit mode with a named profile, review changes and kept local
edits, resolve conflicts, update preview, acknowledge all warnings and supply the reason.
The source base is only checked for plausibility (W13). Export again after every refresh;
re-applying the same file is blocked. Legacy workbook refresh remains deferred.

An **agent loading live data outside that in-app flow** needs explicit owner approval
for each live load under the live-data boundary in AGENTS.md. Preparing, exporting and
validating a file does not authorize such a load. Do not load via a series of independent
editing commands that could leave a partial project.

The shared import limits are 10 MiB of UTF-8 file bytes, 5,000 scope items including
the root, 1,000 phases, and nesting depth 64 (each tree root counts as depth 1).
Before schema validation, import and refresh also check 1,000,000 JSON value nodes,
50,000 entries per array (including every `tags` array: definitions and references),
and general JSON depth 160. The array cap also covers vocabulary, dimension values,
resource assignments, allocation rows and review-note lists. These limits leave
2.44× value-count and over 10× array-width headroom over the populated maximum-count
fixture. Oversized exports carry the same size warning. Export downloads projects above these import bounds with a warning, up to its hard nesting
safety bound of 256 levels. Deeper scope or phase trees return a clear 422 export error.
Import and refresh refuse files above their own limits until they are reduced.

For AI drafts, recommend scope titles up to 500 characters, tag categories and vocabulary
keys up to 100, and vocabulary names/labels up to 200. These are authoring recommendations
for scope titles, tags, dimensions, values and item dimension references; their contract
fields have no length caps so legacy data exports verbatim. Resource-type keys/names,
project code/name and phase names retain their schema limits. Outline codes preserve any
non-empty string, including leading/trailing spaces; prefer trimmed codes in new drafts.
Legacy type, size and override hours/reason are plain strings in the contract and are
validated by running the current calculator (E10). Preserve existing values when editing
an export; schema validity alone does not imply calculator validity.

The Zod contract in `src/contracts/project-transfer.ts` is authoritative. The spec's
V-rule table maps every check to ADR-050 E1–E13 and W1–W6 and lists the refinements,
cross-reference and arithmetic checks JSON Schema cannot express. Import runs the
current published calculator. Refresh runs it only for estimates it writes. Older versions or changed totals require explicit W3
acceptance; unsupported inputs require correction. Source-project history is preserved.

The `"application": "ScopeSigma"` token and `scopesigma.project-transfer` format identifier are the required v0.4.0 identifiers. Earlier product identifiers are unsupported; the download suffix is `.scopesigma.json`.

Format 1.2 adds optional `actualEffortHours` on work packages: null or non-negative plain decimal hours (12 integer digits, up to 6 decimal places). Groups cannot carry it. Import still reads 1.0 and 1.1; an absent key keeps existing actual effort during refresh and starts blank in a new project.

Format 1.3 adds PERT estimates. Versions 1.0–1.2 remain readable for their supported fields and models.

Format 1.4 adds optional `completionPercent` on work packages. Use a plain decimal string from 0 to 100 with up to two decimal places, or `null` to clear it. Omitting the key keeps recorded completion during refresh and starts it blank in a new project. Import and refresh still accept 1.0–1.3.

Format 1.5 adds the built-in `service` and `admin_duration` estimate models (ADR-108). Import and refresh still accept 1.0–1.4.

Format 1.6 adds the top-level `departments` list, the project's Department/Expertise entries in order: `{ "name": "Software" }`, with `"retired": true` for retired entries (ADR-109). A work package names its entry in `discipline`; every name used there must be in the list, and groups carry none. Files older than 1.6 derive the list from the distinct trimmed work-package `discipline` values; values that differ only in case stay separate entries. Import and refresh still accept 1.0–1.5.

Format 1.7 adds optional work-package `contractType` (ADR-111). Use `FIXED_PRICE` for an agreed price or `EFFORT_BASED` when billing for time spent. Use `null` for an unset type. Omission leaves the saved value alone during refresh and starts the field unset on import. Import and refresh still accept 1.0–1.6.

Format 1.8 adds optional phase `endsWithMilestone` and `milestoneLabel` (ADR-112).
Milestones use the phase finish date. The label defaults to the phase’s short name.
Import and refresh still read 1.0–1.7. Refresh preserves omitted milestone values.
Use `false` to clear the flag or `null` to restore the default label.
