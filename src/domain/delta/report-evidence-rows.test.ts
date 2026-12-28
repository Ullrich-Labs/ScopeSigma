import { describe, expect, it } from "vitest";

import { renderBaselineReport } from "./baseline-report";
import { compareBaselines } from "./compare-baselines";
import { component, estimate, item, phase, snapshot } from "./comparison-fixtures";
import { renderResourceCsv } from "./resource-csv";

// Exact evidence rows of the internal report and the resource CSV, found unasserted by mutation testing (task 5).
function comparison() {
  const p = phase("p", 1, "480"), q = phase("q", 2, null);
  const tag = { id: "t", category: "Release", name: "MVP" };
  const dims = [{ id: "d", key: "Machine", name: "Machine", valueId: "m1", valueKey: "M1", label: "Lathe" }];
  const alloc = (hours: string) => ({ target: "x/total", category: "EXPECTED" as const, hours, basisType: "HOURS", basisValue: hours, phase: p });
  const a = snapshot("A", [item("root", null), item("g", "root"), item("w", "g", "2", { tags: [tag], discipline: "SW", dimensions: dims,
    estimate: estimate("w", "2", { lookups: [{ id: "l1", name: "Base", version: "1" }], allocations: [alloc("2")] }),
    resources: [{ resourceTypeId: "sw", name: "Software", assignmentUnits: "0.5", phase: p, resourceDemandHours: "4" }] })], [p]);
  const b = snapshot("B", [item("root", null), item("g", "root"), item("w", "g", "3", { revisionId: "w-r2", tags: [tag], discipline: "SW", dimensions: dims,
    estimate: estimate("w", "3", { revisionId: "estimate-w-r2", overrideSummary: "Approved", allocations: [alloc("3")], components: [component("direct_hours/effort", "3")] }),
    resources: [{ resourceTypeId: "sw", name: "Software", assignmentUnits: "1", phase: q, resourceDemandHours: null }, { resourceTypeId: "adm", name: "Admin", assignmentUnits: null, phase: null, resourceDemandHours: null }] }),
    item("n", "root", "1", { code: null }), item("unestimated", "root", "0", { estimate: null })], [p, q]);
  b.baseline.phaseResolutionMode = "CAPTURED_PHASE"; b.baseline.versionLabel = "v2";
  b.changes = [{ changeSetId: "cs", code: "CR-1", reasonCode: "SCOPE", internalReason: "internal", customerExplanation: null, sourceType: "MANUAL", sourceReference: "REF-9", sequence: 5, scopeItemId: "w", phaseId: null },
    { changeSetId: "cs2", code: null, reasonCode: "PHASE", internalReason: "phase edit", customerExplanation: "Phase moved", sourceType: "MANUAL", sourceReference: null, sequence: 6, scopeItemId: null, phaseId: "q" }];
  return compareBaselines(a, b);
}

describe("baseline evidence report rows", () => {
  it("renders the project identity and selected metric as report lines", () => {
    const lines = renderBaselineReport(comparison()).split("\n");
    expect(lines).toContain("Project identity: project");
    expect(lines).toContain("Metric: EXPECTED_EFFORT");
  });

  it("renders the phase ledger reason alongside the allocation evidence", () => {
    const c = comparison();
    expect(c.phaseLedger.reason).toBe("Only stored allocations are shown. Unallocated effort is not assigned to an invented phase; target totals must not be added across overlapping targets.");
    const lines = renderBaselineReport(c).split("\n");
    const phaseSection = lines.slice(lines.indexOf("## Separate phase allocation ledger"), lines.indexOf("## Separate resource demand ledger"));
    expect(phaseSection).toContain(c.phaseLedger.reason);
  });

  it("renders every section's rows from the comparison", () => {
    const lines = renderBaselineReport(comparison()).split("\n");
    for (const row of [
      "| Baseline | Name / version | Identity | Snapshot sequence | Created | Recorded name / phase resolution | Stored metric h |",
      "| A | A / A | A | 1 | 2026-10-02T12:00:00.000Z | Test / LEGACY_PINNED | 2.000000 |",
      "| B | B / v2 | B | 10 | 2026-10-02T12:00:00.000Z | Test / CAPTURED_PHASE | 4.000000 |",
      "## Exact reconciliation",
      "Stored B 4.000000 h − stored A 2.000000 h = 2.000000 h.",
      "Sum of signed component legs = 2.000000 h. Reconciliation: PASS.",
      "Each A leg is negative; each B leg is positive. Values come from exact stored revisions. No estimate is recalculated for this comparison.",
      "## Exclusive numerical drivers",
      "| Summary | A h | B h | Delta h | Mode | Exact ledger leg IDs |",
      "| COMBINED ESTIMATE CHANGE | 2.000000 | 3.000000 | 1.000000 | ADDITIVE | [\"A\",\"w\",\"direct_hours/effort\"]; [\"B\",\"w\",\"direct_hours/effort\"] |",
      "| ADDED SCOPE | 0.000000 | 1.000000 | 1.000000 | ADDITIVE | [\"B\",\"n\",\"direct_hours/effort\"] |",
      "| root root / g g | 2.000000 | 3.000000 | 1.000000 | ADDITIVE | [\"A\",\"w\",\"direct_hours/effort\"]; [\"B\",\"w\",\"direct_hours/effort\"] |",
      "| SW | 2.000000 | 3.000000 | 1.000000 | ADDITIVE | [\"A\",\"w\",\"direct_hours/effort\"]; [\"B\",\"w\",\"direct_hours/effort\"] |",
      "| Unassigned department | 0.000000 | 1.000000 | 1.000000 | ADDITIVE | [\"B\",\"n\",\"direct_hours/effort\"] |",
      "| Lathe | 2.000000 | 3.000000 | 1.000000 | ADDITIVE | [\"A\",\"w\",\"direct_hours/effort\"]; [\"B\",\"w\",\"direct_hours/effort\"] |",
      "| Unassigned machine | 0.000000 | 1.000000 | 1.000000 | ADDITIVE | [\"B\",\"n\",\"direct_hours/effort\"] |",
      "| Direct hours | 2.000000 | 4.000000 | 2.000000 | ADDITIVE | [\"A\",\"w\",\"direct_hours/effort\"]; [\"B\",\"w\",\"direct_hours/effort\"]; [\"B\",\"n\",\"direct_hours/effort\"] |",
      "## Tags — NON_ADDITIVE",
      "| Release: MVP | 2.000000 | 3.000000 | 1.000000 | NON_ADDITIVE | [\"A\",\"w\",\"direct_hours/effort\"]; [\"B\",\"w\",\"direct_hours/effort\"] |",
      "Tags can overlap. These filtered values cannot be added into the project total or described as removable savings.",
      "## Change Sets — descriptive, NON_ADDITIVE",
      "Several intervening Change Sets may describe the same paired contribution. Their values are not independent causal amounts.",
      "| CR-1 · SCOPE | 2.000000 | 3.000000 | 1.000000 | NON_ADDITIVE | [\"A\",\"w\",\"direct_hours/effort\"]; [\"B\",\"w\",\"direct_hours/effort\"] |",
      "| cs2 · PHASE | 0.000000 | 0.000000 | 0.000000 | NON_ADDITIVE |  |",
      "- CR-1 · SCOPE: internal",
      "- cs2 · PHASE: Phase moved",
      "| Stable identity | Type | Classifications | A code/path | B code/path | A h | B h | Delta h | Estimate changes |",
      "| w | WORK_PACKAGE | MODIFIED | root root / g g / w w | root root / g g / w w | 2.000000 | 3.000000 | 1.000000 | LOOKUP_CHANGE, INPUT_CHANGE, OVERRIDE_CHANGE, PHASE_ALLOCATION_CHANGED, COMPONENT_VALUE_CHANGED |",
      "| n | WORK_PACKAGE | ADDED | — | root root / n | 0.000000 | 1.000000 | 1.000000 | ESTIMATE_ADDED |",
      "| unestimated | WORK_PACKAGE | ADDED | — | root root / unestimated unestimated | 0.000000 | 0.000000 | 0.000000 |  |",
      "## Paired component changes",
      "| Work package | Component key | Label | Classification | A h | B h | Delta h | Exclusive driver | Concurrent labels | Ledger leg IDs |",
      "| w | direct_hours/effort | direct_hours/effort | VALUE_CHANGED | 2.000000 | 3.000000 | 1.000000 | COMBINED_ESTIMATE_CHANGE | LOOKUP_CHANGE, INPUT_CHANGE, OVERRIDE_CHANGE | [\"A\",\"w\",\"direct_hours/effort\"]; [\"B\",\"w\",\"direct_hours/effort\"] |",
      "| n | direct_hours/effort | direct_hours/effort | ADDED | 0.000000 | 1.000000 | 1.000000 | ADDED_SCOPE |  | [\"B\",\"n\",\"direct_hours/effort\"] |",
      "| A | w / root root / g g / w w | estimate-w-r1 | Direct hours / 1 / model-v1 | Base / 1 / l1 | None | {\"hours\":\"2\"} |",
      "| B | w / root root / g g / w w | estimate-w-r2 | Direct hours / 1 / model-v1 | None | Approved | {\"hours\":\"3\"} |",
      "| A | n / Absent | No estimate | — | — | — | — |",
      "| B | n / root root / n | estimate-n-r1 | Direct hours / 1 / model-v1 | None | None | {\"hours\":\"1\"} |",
      "| Leg ID | Side | Stable work package | Scope revision | Estimate identity | Estimate revision | Component | Category | Code | Path | Stored h | Signed h |",
      "| [\"A\",\"w\",\"direct_hours/effort\"] | A | w | w-r1 | estimate-w | estimate-w-r1 | direct_hours/effort | EXPECTED | w | root root / g g / w w | 2.000000 | -2.000000 |",
      "| [\"B\",\"n\",\"direct_hours/effort\"] | B | n | n-r1 | estimate-n | estimate-n-r1 | direct_hours/effort | EXPECTED | — | root root / n | 1.000000 | 1.000000 |",
      "## Phase revision changes",
      "| Stable phase | Classification | A name | A revision | B name | B revision |",
      "| p | UNCHANGED | Phase p | p-r1 | Phase p | p-r1 |",
      "| q | ADDED | — | — | Phase q | q-r2 |",
      "| Phase p · x/total | 2.000000 | 3.000000 | 1.000000 | ADDITIVE | [\"A\",\"w\",\"x/total\",\"p\"]; [\"B\",\"w\",\"x/total\",\"p\"] |",
      "| [\"A\",\"w\",\"x/total\",\"p\"] | A | w | estimate-w-r1 | x/total | Phase p (p) | p-r1 | 2.000000 | -2.000000 | p-r1 | LEGACY_PINNED | Phase p · r1 · 480 working min · Undated → Undated |",
      "| [\"B\",\"w\",\"x/total\",\"p\"] | B | w | estimate-w-r2 | x/total | Phase p (p) | p-r1 | 3.000000 | 3.000000 | p-r1 | CAPTURED_PHASE | Phase p · r1 · 480 working min · Undated → Undated |",
      "## Separate resource demand ledger",
      "| Resource / phase | A FTE | B FTE | Delta FTE | A demand h | B demand h | Delta demand h | Ledger leg IDs |",
      "| Software · Phase p | 0.500000 | 0.000000 | -0.500000 | 4.000000 | 0.000000 | -4.000000 | [\"A\",\"w\",\"sw\",\"p\",\"0\"] |",
      "| Software · Phase q | 0.000000 | 1.000000 | 1.000000 | 0.000000 | Unknown | Unknown | [\"B\",\"w\",\"sw\",\"q\",\"0\"] |",
      "| Admin · No phase | 0.000000 | 0.000000 | 0.000000 | 0.000000 | 0.000000 | 0.000000 | [\"B\",\"w\",\"adm\",\"\",\"1\"] |",
      "### Legacy pinning effect bridge (non-authoritative companions)",
      "L_A + E_A + (C_B − C_A) − E_B = L_B. Pre-A pinning effects do not identify an interval Change Set.",
      "| Resource / phase | A context | B context | L_A h | E_A h | Real change h | E_B h | L_B h | Reconciled |",
      "| Software · Phase p | Phase p · r1 · 480 working min · Undated → Undated |  | 4.000000 | 0.000000 | -4.000000 | 0.000000 | 0.000000 | PASS |",
      "| Software · Phase q |  | Phase q · r2 · Unknown working min · Undated → Undated | 0.000000 | 0.000000 | — | — | — | Unknown |",
      "| Admin · No phase |  | No phase · Qualitative | 0.000000 | 0.000000 | 0.000000 | 0.000000 | 0.000000 | PASS |",
      "| [\"A\",\"w\",\"sw\",\"p\",\"0\"] | A | w | w-r1 | Software (sw) | Phase p | p-r1 | -0.500000 | -4.000000 | LEGACY_PINNED | p-r1 | Phase p · r1 · 480 working min · Undated → Undated | 4.000000 | 0.000000 |",
      "| [\"B\",\"w\",\"sw\",\"q\",\"0\"] | B | w | w-r2 | Software (sw) | Phase q | q-r2 | 1.000000 | Unknown | CAPTURED_PHASE | q-r2 | Phase q · r2 · Unknown working min · Undated → Undated | — | — |",
      "| [\"B\",\"w\",\"adm\",\"\",\"1\"] | B | w | w-r2 | Admin (adm) | — | — | Qualitative | Unknown | CAPTURED_PHASE | — | No phase · Qualitative | — | — |",
      "## Change context",
      "| Sequence | Change Set | Reason | Explanation | Source | Reference | Affected scope / phase |",
      "| 5 | CR-1 (cs) | SCOPE | internal | MANUAL | REF-9 | w |",
      "| 6 |  (cs2) | PHASE | Phase moved | MANUAL | — | q |",
    ]) expect(lines).toContain(row);
    const basis = lines.slice(lines.indexOf("## Stored estimate basis"), lines.indexOf("## Canonical effort ledger"));
    expect(basis).toContain("| Side | Stable work package / path | Estimate revision | Model / version / identity | Lookup names / versions / identities | Override summary | Validated input JSON |");
    expect(basis.filter(line => /^\| [AB] \| /.test(line))).toHaveLength(4);
    expect(lines).toContain("FTE assignment units and duration-derived resource hours are separate from engineering effort. Sequential phases are not simultaneous headcount. Missing authoritative duration is unknown; qualitative requirements are excluded from numeric totals.");
    expect(lines.slice(-4)).toEqual(["## Warnings", "", "None.", ""]);
  });
});

describe("resource CSV export", () => {
  it("exports exact summaries and every leg with a byte-order mark and CRLF rows", () => {
    expect(renderResourceCsv(comparison()).split("\r\n")).toEqual([
      "﻿\"Resource / phase\",\"A mode\",\"B mode\",\"A contexts\",\"B contexts\",\"A FTE\",\"B FTE\",\"A demand h\",\"A pinning effect h\",\"Real change h\",\"B pinning effect h\",\"B demand h\",\"Bridge reconciled\",\"Exact leg IDs\"",
      "\"Software · Phase p\",\"LEGACY_PINNED\",\"CAPTURED_PHASE\",\"Phase p · r1 · 480 working min · Undated → Undated\",\"\",\"0.500000\",\"0.000000\",\"4.000000\",\"0.000000\",\"-4.000000\",\"0.000000\",\"0.000000\",\"true\",\"[\"\"A\"\",\"\"w\"\",\"\"sw\"\",\"\"p\"\",\"\"0\"\"]\"",
      "\"Software · Phase q\",\"LEGACY_PINNED\",\"CAPTURED_PHASE\",\"\",\"Phase q · r2 · Unknown working min · Undated → Undated\",\"0.000000\",\"1.000000\",\"0.000000\",\"0.000000\",\"Unknown\",\"Unknown\",\"Unknown\",\"Unknown\",\"[\"\"B\"\",\"\"w\"\",\"\"sw\"\",\"\"q\"\",\"\"0\"\"]\"",
      "\"Admin · No phase\",\"LEGACY_PINNED\",\"CAPTURED_PHASE\",\"\",\"No phase · Qualitative\",\"0.000000\",\"0.000000\",\"0.000000\",\"0.000000\",\"0.000000\",\"0.000000\",\"0.000000\",\"true\",\"[\"\"B\"\",\"\"w\"\",\"\"adm\"\",\"\"\"\",\"\"1\"\"]\"",
      "",
      "\"Exact leg\",\"Side\",\"Scope revision\",\"Resource\",\"Phase\",\"Mode\",\"Saved pin\",\"Effective revision\",\"Effective context\",\"FTE\",\"Demand h\",\"Companion h\",\"Pinning effect h\"",
      "\"[\"\"A\"\",\"\"w\"\",\"\"sw\"\",\"\"p\"\",\"\"0\"\"]\",\"A\",\"w-r1\",\"Software\",\"Phase p\",\"LEGACY_PINNED\",\"p-r1\",\"p-r1\",\"Phase p · r1 · 480 working min · Undated → Undated\",\"0.5\",\"4\",\"4.000000\",\"0.000000\"",
      "\"[\"\"B\"\",\"\"w\"\",\"\"sw\"\",\"\"q\"\",\"\"0\"\"]\",\"B\",\"w-r2\",\"Software\",\"Phase q\",\"CAPTURED_PHASE\",\"q-r2\",\"q-r2\",\"Phase q · r2 · Unknown working min · Undated → Undated\",\"1\",\"Unknown\",\"Unknown\",\"Unknown\"",
      "\"[\"\"B\"\",\"\"w\"\",\"\"adm\"\",\"\"\"\",\"\"1\"\"]\",\"B\",\"w-r2\",\"Admin\",\"Unknown\",\"CAPTURED_PHASE\",\"Unknown\",\"Unknown\",\"No phase · Qualitative\",\"Unknown\",\"Unknown\",\"Unknown\",\"Unknown\"",
      "",
    ]);
  });
});

describe("resource CSV multi-leg cells", () => {
  it("joins several contexts and leg identities with semicolons", () => {
    const p = phase("p", 1, "480"), r1 = phase("p", 2, "960");
    const row = (rev: typeof p) => ({ resourceTypeId: "sw", name: "Software", assignmentUnits: "1", phase: rev, resourceDemandHours: "8" });
    const a = snapshot("A", [item("root", null), item("w", "root", "1", { resources: [row(p), row(r1)] })], [p]);
    const b = snapshot("B", [item("root", null), item("w", "root", "1", { resources: [row(p), row(r1)] })], [p]);
    const summary = renderResourceCsv(compareBaselines(a, b)).split("\r\n")[1]!;
    expect(summary).toContain('"Phase p · r1 · 480 working min · Undated → Undated; Phase p · r2 · 960 working min · Undated → Undated"');
    expect(summary).toContain('"[""A"",""w"",""sw"",""p"",""0""]; [""A"",""w"",""sw"",""p"",""1""]; [""B"",""w"",""sw"",""p"",""0""]; [""B"",""w"",""sw"",""p"",""1""]"');
  });
});
