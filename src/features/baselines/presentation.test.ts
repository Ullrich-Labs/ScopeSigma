import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PhaseVersion } from "./comparison-view";
import { customerReportFixture } from "@/domain/delta/customer-report-fixture";
import { describe, expect, it } from "vitest";
import type { BaselineComparison, ResourceLeg, ResourceSummary } from "@/contracts/baseline-delta";
import { phaseDurationLabel } from "@/features/editing/phase-duration";
import { phaseAnnotationLabels, resourceLabels, summaryLabel, summaryPresentations, scopeSearchText, componentSearchText, changeContextSearchText, resourceSearchText } from "./presentation";

const leg = (id: string, phaseRevisionId: string, side: "A" | "B"): ResourceLeg => ({
  id, phaseRevisionId, side, resourceName: "PLC", phaseName: "Commissioning", phaseResolutionMode: "LEGACY_PINNED",
  phaseAnnotation: "Commissioning", savedPhaseRevisionId: phaseRevisionId, companionDemandHours: "20", legacyPinningEffectHours: "0",
  scopeItemId: "scope", scopeRevisionId: "revision", resourceTypeId: "resource", phaseId: "phase",
  assignmentUnits: "0.2", signedAssignmentUnits: side === "A" ? "-0.2" : "0.2", resourceDemandHours: "20", signedResourceDemandHours: side === "A" ? "-20" : "20",
});
const row = (id: string, legIds: string[]): ResourceSummary => ({
  id, legIds, label: "PLC · Commissioning · 01a1946e", beforePhaseAnnotations: [], afterPhaseAnnotations: [],
  beforeCompanionHours: "20", afterCompanionHours: "20", beforePinningEffectHours: "0", afterPinningEffectHours: "0", realChangeHours: "0", bridgeReconciled: true,
  beforeUnits: "0.2", afterUnits: "0.2", deltaUnits: "0", beforeHours: "20", afterHours: "20", deltaHours: "0", qualitativeCount: 0,
});

describe("resource display labels", () => {
  it("preserves a user-entered branch or discipline label exactly", () => {
    const row = { id: "branch", label: "1 GROUP / PLC", before: "1", after: "2", delta: "1", legIds: [], mode: "ADDITIVE" as const };
    const comparison = { summaries: { drivers: [], changeSets: [], tags: [], hierarchy: [row], disciplines: [], machines: [], profiles: [] },
      phaseLedger: { summaries: [], legs: [] }, legs: [], changeContext: [] } as unknown as BaselineComparison;
    expect(summaryLabel(row, comparison)).toBe("1 GROUP / PLC");
  });
  it("derives a name from structured fields while preserving the complete comparison for exports", () => {
    const comparison = { resourceLedger: { legs: [leg("a", "revision-a", "A"), leg("b", "revision-b", "B")], summaries: [row("one", ["a", "b"])], note: "" } };
    const original = JSON.stringify(comparison);
    expect(resourceLabels(comparison).get("one")).toBe("PLC · Commissioning");
    expect(JSON.stringify(comparison)).toBe(original);
  });
  it("does not claim a phase changed when distinct unchanged phases share names", () => {
    const legs = [leg("a1", "one", "A"), leg("b1", "one", "B"),
      { ...leg("a2", "two", "A"), phaseId: "another-phase" }, { ...leg("b2", "two", "B"), phaseId: "another-phase" }];
    const comparison = { resourceLedger: { legs, summaries: [row("one", ["a1", "b1"]), row("two", ["a2", "b2"])], note: "" } };
    const labels = [...resourceLabels(comparison).values()];
    expect(new Set(labels).size).toBe(2);
    for (const label of labels) { expect(label).toContain("separate resource or phase"); expect(label).not.toContain("changed between baselines"); }
  });
  it("disambiguates same-name revision buckets in words without regrouping or UUID prefixes", () => {
    const comparison = { resourceLedger: { legs: [leg("a", "revision-a", "A"), leg("b", "revision-b", "B")], summaries: [row("one", ["a"]), row("two", ["b"])], note: "" } };
    const labels = [...resourceLabels(comparison).values()];
    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(2);
    for (const label of labels) { expect(label).toContain("phase changed between baselines"); expect(label).not.toContain("01a1946e"); }
    expect(labels[0]).toContain("baseline A"); expect(labels[1]).toContain("baseline B");
  });
});


describe("comparison labels and search", () => {
  it("distinguishes uncoded scope changes with the same reason by saved state", () => {
    const comparison = customerReportFixture().comparison;
    const changes = comparison.changeContext.filter(change => change.code === null);
    expect(changes).toHaveLength(2);
    for (const change of changes) change.scopeItemId = "same-scope-item";

    const presentations = summaryPresentations(comparison);
    const displayedChanges = changes.map(change => {
      const row = comparison.summaries.changeSets.find(row => row.id === change.changeSetId)!;
      return presentations.get(row)!;
    });
    expect(displayedChanges.map(display => display.savedState)).toEqual(changes.map(change => change.sequence));
    for (const [index, display] of displayedChanges.entries()) {
      expect(display.label).toBe("Unlabelled Change Set · New customer requirement");
      expect(display.search).toContain(`Saved state ${changes[index]!.sequence}`);
    }
  });

  it.each(["scope", "phase"])("uses the latest saved state for a mixed Change Set with %s context first", first => {
    const comparison = customerReportFixture().comparison;
    const scope = comparison.changeContext.find(change => change.code === null && change.scopeItemId)!;
    const phase = { ...scope, scopeItemId: null, phaseId: "phase", sequence: scope.sequence + 1 };
    comparison.changeContext = first === "scope" ? [scope, phase] : [phase, scope];

    const row = comparison.summaries.changeSets.find(row => row.id === scope.changeSetId)!;
    expect(summaryPresentations(comparison).get(row)).toMatchObject({
      label: "Unlabelled Change Set · New customer requirement", savedState: phase.sequence,
    });
  });

  it("keeps row explanations, distinguishes uncoded Change Sets and indexes visible and raw search words", () => {
    const c = customerReportFixture().comparison;
    const displays = summaryPresentations(c);
    const rows = c.summaries.changeSets;
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      const display = displays.get(row)!;
      const context = c.changeContext.find(change => change.changeSetId === row.id)!;
      expect(display.note).toBe(row.note);
      expect(display.search).toContain(context.reasonCode);
      expect(display.search).toContain("New customer requirement");
      if (!context.code) expect(display.label).toContain("Unlabelled Change Set");
    }
    expect(new Set(rows.map(row => {
      const display = displays.get(row)!;
      return `${display.label}/${display.savedState ?? ""}`;
    })).size).toBe(rows.length);
    const scope = c.items.find(row => row.nodeType === "WORK_PACKAGE")!;
    scope.estimateChanges = ["INPUT_CHANGE"];
    expect(scopeSearchText(scope)).toContain("INPUT_CHANGE");
    expect(scopeSearchText(scope)).toContain("Changed estimate inputs");
    const component = c.components[0]!;
    component.causes = ["INPUT_CHANGE"];
    expect(componentSearchText(component)).toContain("Changed estimate inputs");
    expect(componentSearchText(component)).toContain("INPUT_CHANGE");
    expect(changeContextSearchText(c.changeContext[0]!)).toContain("New customer requirement");
  });
  it("uses the final matching phase leg and preserves vocabulary labels and group identity", () => {
    const c = customerReportFixture().comparison;
    const a = { id: "before", phaseName: "Old phase", target: "EXPECTED_TOTAL" };
    const b = { id: "after", phaseName: "Renamed phase", target: "EXPECTED_TOTAL" };
    c.phaseLedger.legs = [a, b] as typeof c.phaseLedger.legs;
    const summary = { id: "UNASSIGNED", label: "Old phase EXPECTED_TOTAL", note: "Customer note", legIds: ["before", "after"], before: "1", after: "2", delta: "1", mode: "ADDITIVE" as const };
    c.phaseLedger.summaries = [summary];
    c.summaries.disciplines = [{ ...summary, label: "PLC" }];
    c.summaries.machines = [{ ...summary, label: "FIXED" }];
    const displays = summaryPresentations(c);
    expect(displays.get(summary)).toEqual({ label: "Renamed phase · Expected effort total", note: "Customer note", search: expect.stringContaining("EXPECTED_TOTAL") });
    expect(displays.get(c.summaries.disciplines[0]!)!.label).toBe("PLC");
    expect(displays.get(c.summaries.machines[0]!)!.label).toBe("FIXED");
  });
});

it("searches resource display labels, raw keys and both saved phase annotations", () => {
  const resource = { ...row("resource", []), beforePhaseAnnotations: ["Old phase name"], afterPhaseAnnotations: ["New phase name"] };
  const search = resourceSearchText(resource, "PLC · New phase name");
  for (const label of ["PLC · New phase name", "Old phase name", "New phase name", resource.label]) expect(search).toContain(label);
});

it("formats saved phase versions and exact durations from structured fields without altering evidence", () => {
  const c = customerReportFixture().comparison;
  const phase = { id: "phase", revisionId: "phase-r1", revisionNumber: 1, name: "My r1 · 6000.000000 working min", code: null, workingDurationMinutes: "6000.000000", startDate: null, finishDate: null, calendarName: null };
  c.phaseChanges = [{ phaseId: phase.id, before: phase, after: null, classification: "REMOVED" }];
  const raw = `${phase.name} · r1 · 6000.000000 working min · Undated → Undated`;
  c.resourceLedger.legs = [{ ...leg("a", phase.revisionId, "A"), phaseAnnotation: raw }];
  const before = JSON.stringify(c);
  const label = `${phase.name} · 100 working hours · No start date → No finish date`;
  expect(phaseAnnotationLabels(c).get(raw)).toEqual({ label, technical: `${label} · Phase revision 1` });
  expect(phaseDurationLabel("6000.125000")).toBe("100.00208333 working hours");
  expect(phaseDurationLabel(null)).toBe("Working duration unknown");
  expect(JSON.stringify(c)).toBe(before);
});

it.each([["90.500000", "1.50833333"], ["90.250000", "1.50416667"]])("labels and formats %s minutes behind a fractional phase duration", (minutes, hours) => {
  const phase = { id: "phase", revisionId: "phase-r1", revisionNumber: 1, name: "Design", code: null,
    workingDurationMinutes: minutes, startDate: null, finishDate: null, calendarName: null };
  const html = renderToStaticMarkup(createElement(PhaseVersion, { phase }));
  expect(html).toContain(`<small title="Recorded duration: ${hours} working hours">${hours} working hours</small>`);
});
