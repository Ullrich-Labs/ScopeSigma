import { describe, expect, it } from "vitest";
import { compareBaselines } from "./compare-baselines";
import { item, phase, snapshot } from "./comparison-fixtures";

describe("vocabulary comparison labels", () => {
  it("keeps id groups and amounts across renames, including combined Machine labels", () => {
    const leaf = item("w", "root", "5", { tags: [{ id: "t", category: "Feature", name: "Old" }], dimensions: [
      { id: "machine", key: "machine", name: "Machine", valueId: "v1", valueKey: "one", label: "First" },
      { id: "machine", key: "machine", name: "Machine", valueId: "v2", valueKey: "two", label: "Second" },
    ] });
    const a = snapshot("A", [item("root", null), leaf]);
    const b = structuredClone(a); b.baseline = { ...b.baseline, id: "B", name: "B", snapshotSequence: 2 };
    b.items[1]!.tags[0]!.name = "New"; b.items[1]!.dimensions[0]!.label = "Renamed first";
    const c = compareBaselines(a, b);
    expect(c.delta).toBe("0.000000"); expect(c.components[0]!.classification).toBe("UNCHANGED");
    expect(c.summaries.tags).toHaveLength(1); expect(c.summaries.tags[0]).toMatchObject({ beforeLabel: "Feature: Old", afterLabel: "Feature: New", delta: "0.000000" });
    expect(c.summaries.machines[0]!.label).toBe('Renamed first + Second (called "First + Second" in A)');
  });
  it("uses a side's dictionary even when that entry has no assignments there, and falls back when absent", () => {
    const a = snapshot("A", [item("w", null, "5", { tags: [{ id: "t", category: "Feature", name: "Old" }] })]);
    const b = snapshot("B", [item("w", null, "5")]);
    b.vocabulary = { tags: [{ id: "t", category: "Feature", name: "New" }], dimensionValues: [], resourceTypes: [] };
    expect(compareBaselines(a, b).summaries.tags[0]!.label).toBe('Feature: New (called "Feature: Old" in A)');
    b.vocabulary.tags = [];
    expect(compareBaselines(a, b).summaries.tags[0]!.label).toBe("Feature: Old");
  });
  it("preserves the last effective saved phase label on mixed legacy resource buckets", () => {
    const old = { ...phase("p", 1), name: "Old phase" }, newer = { ...phase("p", 2), name: "Later saved phase" }, captured = { ...phase("p", 3), name: "Captured phase" };
    const resource = (saved: typeof old) => ({ resourceTypeId: "r", name: "Resource", phase: saved, assignmentUnits: "0.2", resourceDemandHours: "1.6" });
    const a = snapshot("A", [item("one", null, "5", { resources: [resource(old)] }), item("two", null, "5", { resources: [resource(newer)] })], [captured]);
    a.baseline.phaseResolutionMode = "LEGACY_PINNED";
    expect(compareBaselines(a, a).resourceLedger.summaries[0]!.label).toBe("Resource · Later saved phase");
  });
  it("does not invent a No phase label for a phase absent on the opposite side", () => {
    const p = phase("p"), a = snapshot("A", [item("w", null, "5", { resources: [{ resourceTypeId: "r", name: "Resource", phase: p, assignmentUnits: null, resourceDemandHours: null }] })], [p]);
    const b = snapshot("B", [item("w", null, "5")]);
    b.vocabulary = { tags: [], dimensionValues: [], resourceTypes: [{ id: "r", name: "Resource" }] };
    expect(compareBaselines(a, b).resourceLedger.summaries[0]!.label).toBe("Resource · Phase p");
    expect(compareBaselines(a, b).resourceLedger.summaries[0]!.afterLabel).toBeNull();
  });
});
