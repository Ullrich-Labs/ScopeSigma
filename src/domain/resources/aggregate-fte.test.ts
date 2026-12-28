import { describe, expect, it } from "vitest";
import { aggregateFteDemand, type FteAssignmentValue } from "./aggregate-fte";

const assignment: FteAssignmentValue = { resourceTypeId: "SW", phaseId: "p", phaseRevisionId: "r1", assignmentUnits: "1.25", workingDurationMinutes: "60" };

describe("independent FTE demand", () => {
  it("accepts an empty project and qualitative requirements without quantitative buckets", () => {
    expect(aggregateFteDemand([])).toEqual([]);
    expect(aggregateFteDemand([{ ...assignment, assignmentUnits: null }])).toEqual([]);
  });
  it("adds many small independent assignments before rounding, without capping units at one", () => {
    const rows = Array.from({ length: 300 }, () => ({ ...assignment, assignmentUnits: "0.0001" }));
    const before = structuredClone(rows);
    expect(aggregateFteDemand([...rows, assignment])).toEqual([
      { resourceTypeId: "SW", phaseId: "p", phaseRevisionId: "r1", assignmentUnits: "1.2800", resourceDemandHours: "1.280000" },
    ]);
    expect(rows).toEqual(before);
  });
  it("sums unrounded contributions before storage rounding (no per-assignment rounding)", () => {
    // 300 x 0.0001 FTE over one minute = 0.0005 h; rounding each contribution to 6 dp first would give 0.000600.
    const rows = Array.from({ length: 300 }, () => ({ ...assignment, assignmentUnits: "0.0001", workingDurationMinutes: "1" }));
    expect(aggregateFteDemand(rows)).toEqual([
      { resourceTypeId: "SW", phaseId: "p", phaseRevisionId: "r1", assignmentUnits: "0.0300", resourceDemandHours: "0.000500" },
    ]);
  });
  it.each([{ phaseId: null }, { phaseRevisionId: null }])("rejects quantitative demand missing its phase context: %j", patch => {
    expect(() => aggregateFteDemand([{ ...assignment, ...patch }])).toThrow("must pin a phase revision");
  });
  it("rejects inconsistent effective duration even on a qualitative working row", () => {
    expect(() => aggregateFteDemand([assignment, { ...assignment, resourceTypeId: "PLC", assignmentUnits: null, workingDurationMinutes: "120" }], "WORKING")).toThrow("One effective phase");
  });
  it("rejects conflicting durations within a legacy revision bucket", () => {
    expect(() => aggregateFteDemand([assignment, { ...assignment, workingDurationMinutes: "120" }], "LEGACY_PINNED")).toThrow("One effective phase");
  });
  it("preserves tiny units and unknown duration independently and sorts resource buckets", () => {
    expect(aggregateFteDemand([
      { ...assignment, resourceTypeId: "SW", assignmentUnits: "0.0001", workingDurationMinutes: null },
      { ...assignment, resourceTypeId: "PLC", assignmentUnits: "2", workingDurationMinutes: null },
    ])).toEqual([
      { resourceTypeId: "PLC", phaseId: "p", phaseRevisionId: "r1", assignmentUnits: "2.0000", resourceDemandHours: null },
      { resourceTypeId: "SW", phaseId: "p", phaseRevisionId: "r1", assignmentUnits: "0.0001", resourceDemandHours: null },
    ]);
  });
});
