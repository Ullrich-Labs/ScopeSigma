import { describe, expect, it } from "vitest";
import { phaseResolutionLabel, resolvePhase } from "./resolution";
import { aggregateFteDemand } from "@/domain/resources/aggregate-fte";
import type { WorkspacePhase } from "@/contracts/scope-workspace";

describe("D-089 explicit resolution and aggregation", () => {
  const row = { resourceTypeId: "sw", phaseId: "p", phaseRevisionId: "r1", assignmentUnits: "1.2", workingDurationMinutes: "9600" };
  it("groups by stable phase and rejects mixed effective context across resources", () => {
    expect(aggregateFteDemand([row, row])[0]).toMatchObject({ assignmentUnits: "2.4000", resourceDemandHours: "384.000000" });
    expect(() => aggregateFteDemand([row, { ...row, resourceTypeId: "plc", phaseRevisionId: "r2" }])).toThrow("One effective phase");
    expect(aggregateFteDemand([row, { ...row, phaseRevisionId: "r2", workingDurationMinutes: "14400" }], "LEGACY_PINNED")).toHaveLength(2);
  });
  it("fails explicitly on missing resolution without falling back to a saved pin", () => {
    expect(() => resolvePhase({ mode: "WORKING", phases: new Map() }, "p", "r1")).toThrow("integrity error");
  });

  const saved: WorkspacePhase = { id: "p", revisionId: "r1", revisionNumber: 1, name: "Old", code: null, workingDurationMinutes: "60", startDate: null, finishDate: null, calendarName: null };
  const current: WorkspacePhase = { ...saved, revisionId: "r2", revisionNumber: 2, name: "New", workingDurationMinutes: "120" };
  it("resolves a working phase from stable identity even when the saved pin differs", () => {
    expect(resolvePhase({ mode: "WORKING", phases: new Map([["p", current]]) }, "p", "r1")).toBe(current);
  });
  it("resolves historical legacy context from the saved revision", () => {
    expect(resolvePhase({ mode: "LEGACY_PINNED", revisions: new Map([["r1", saved], ["r2", current]]) }, "p", "r1")).toBe(saved);
  });
  it.each(["WORKING", "LEGACY_PINNED"] as const)("rejects a foreign stable identity in the %s map", mode => {
    const foreign = { ...saved, id: "foreign" };
    const context = mode === "LEGACY_PINNED" ? { mode, revisions: new Map([["r1", foreign]]) } : { mode, phases: new Map([["p", foreign]]) };
    expect(() => resolvePhase(context, "p", "r1")).toThrow("integrity error");
  });
  it("labels missing legacy metadata explicitly", () => {
    expect(phaseResolutionLabel(undefined)).toBe("Captured before phase-follow (saved phase versions)");
    expect(phaseResolutionLabel("LEGACY_PINNED")).toBe("Captured before phase-follow (saved phase versions)");
    expect(phaseResolutionLabel("CAPTURED_PHASE")).toBe("Phases follow current version");
  });
});
