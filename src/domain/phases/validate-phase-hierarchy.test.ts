import { describe, expect, it } from "vitest";
import { validatePhaseHierarchy } from "./validate-phase-hierarchy";

describe("phase hierarchy validation", () => {
  it.each([
    { nodes: [] },
    { nodes: [{ id: "a", parentPhaseId: null }, { id: "b", parentPhaseId: null }] },
    { nodes: [{ id: "child", parentPhaseId: "parent" }, { id: "parent", parentPhaseId: null }] },
  ])("accepts empty, multiple-root and child-first trees: %j", ({ nodes }) => {
    expect(() => validatePhaseHierarchy(nodes)).not.toThrow();
  });
  it.each([
    ["DUPLICATE_PHASE", "A phase occurs more than once.", [{ id: "a", parentPhaseId: null }, { id: "a", parentPhaseId: null }]],
    ["PHASE_PARENT_NOT_FOUND", "Parent phase foreign is not in the same project state.", [{ id: "a", parentPhaseId: "foreign" }]],
    ["PHASE_CYCLE", "Phase cycle detected at a.", [{ id: "a", parentPhaseId: "a" }]],
    ["PHASE_CYCLE", "Phase cycle detected at a.", [{ id: "a", parentPhaseId: "b" }, { id: "b", parentPhaseId: "a" }]],
  ] as const)("rejects %s for %j with its domain message", (code, message, nodes) => {
    expect(() => validatePhaseHierarchy(nodes)).toThrow(expect.objectContaining({ name: "PhaseHierarchyError", code, message }));
  });
});
