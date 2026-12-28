import { describe, expect, it } from "vitest";
import type { EditingEstimateValues, EditingModel, EditingSnapshot } from "@/contracts/editing";
import { autoAllocation, defaultCalculatorId, directFollowHours, followPreviewDraft, keepsAllocationFollow } from "./estimate-defaults";

const model = (id: string, editable = true): EditingModel => ({
  id, editable, familyKey: "direct_hours", name: id, version: "v1", inputSchema: {}, lookupSetVersionIds: [],
  allocationTargets: [{ key: "optional", policy: "OPTIONAL", metricCategory: "EXPECTED" }, { key: "required", policy: "REQUIRED", metricCategory: "EXPECTED" }],
});
function snapshot(estimates: { id: string; sequence: number; revision?: number }[] = [], models = [model("a"), model("b")]): EditingSnapshot {
  return { items: estimates.map((row, index) => ({ id: String(index), estimate: {
    projectSequence: row.sequence, revisionNumber: row.revision ?? 1, revisionId: String(100 - index), values: { modelVersionId: row.id },
  } })), models, phases: [{ id: "phase", revisionId: "phase-r1", isCurrent: true }] } as EditingSnapshot;
}
const values = (hours = "0"): EditingEstimateValues => ({ modelVersionId: "a", inputsJson: {}, lookupSetVersionIds: [],
  allocations: [{ allocationTargetKey: "required", phaseId: "phase", phaseRevisionId: "phase-r1", hours, sortOrder: 0 }] });

describe("new estimate defaults", () => {
  it("leaves the calculator empty without estimates", () => expect(defaultCalculatorId(snapshot())).toBe(""));
  it("defaults from the greatest project sequence, not revision, UUID or item order", () => {
    expect(defaultCalculatorId(snapshot([{ id: "a", sequence: 9, revision: 1 }, { id: "b", sequence: 2, revision: 99 }]))).toBe("a");
  });
  it("accepts a tie using one calculator but rejects a mixed-calculator tie", () => {
    expect(defaultCalculatorId(snapshot([{ id: "a", sequence: 9 }, { id: "a", sequence: 9 }]))).toBe("a");
    expect(defaultCalculatorId(snapshot([{ id: "a", sequence: 9 }, { id: "b", sequence: 9 }]))).toBe("");
  });
  it("rejects the latest historical or unknown calculator without falling back", () => {
    for (const id of ["b", "missing"]) expect(defaultCalculatorId(snapshot([{ id: "a", sequence: 1 }, { id, sequence: 2 }], [model("a"), model("b", false)]))).toBe("");
  });
  it("starts the auto row at zero with the first required target and current phase", () => {
    expect(autoAllocation(snapshot(), model("a"))).toEqual(values().allocations[0]);
    const s = snapshot(); s.phases = [];
    expect(autoAllocation(s, model("a"))).toBeNull();
    expect(autoAllocation(snapshot(), model("a", false))).toBeNull();
    const m = model("a"); m.allocationTargets.shift();
    m.allocationTargets[0]!.policy = "NONE";
    expect(autoAllocation(snapshot(), m)).toBeNull();
  });
  it("uses the first non-NONE target if none is required and retargets for a different calculator", () => {
    const m = model("b"); m.allocationTargets = [{ key: "new", policy: "OPTIONAL", metricCategory: "EXPECTED" }];
    expect(autoAllocation(snapshot(), m)?.allocationTargetKey).toBe("new");
  });
  it.each(["0", "100.00"])("mirrors valid Direct Hours text %s", text => expect(directFollowHours(text, "7")).toBe(text));
  it.each(["", "-1", "1,2", "12.", ".5"])("keeps last hours for invalid text %s", text => expect(directFollowHours(text, "7")).toBe("7"));
  it("ends follow on hours, second row or removal and preserves it for target/phase changes", () => {
    for (const action of ["hours", "add", "remove"] as const) expect(keepsAllocationFollow(true, action)).toBe(false);
    for (const action of ["target", "phase"] as const) {
      expect(keepsAllocationFollow(true, action)).toBe(true);
      expect(keepsAllocationFollow(false, action)).toBe(false);
    }
  });
  it("requests one Legacy re-preview only for a changed expected value, and never follows a revision", () => {
    const proposal = values();
    const followed = followPreviewDraft(proposal, true, "12.5")!;
    expect(followed.allocations[0]?.hours).toBe("12.5");
    expect(proposal.allocations[0]?.hours).toBe("0");
    expect(followPreviewDraft(followed, true, "12.500")).toBeNull();
    // #925: the preview's stored precision is not copied into the Hours input.
    expect(followPreviewDraft(proposal, true, "355.500000")!.allocations[0]?.hours).toBe("355.5");
    expect(followPreviewDraft(proposal, true, "12.000000")!.allocations[0]?.hours).toBe("12");
    expect(followPreviewDraft(proposal, false, "12.5")).toBeNull();
    expect(followPreviewDraft(proposal, true, null)).toBeNull();
    expect(followPreviewDraft({ ...proposal, allocations: [...proposal.allocations, ...proposal.allocations] }, true, "12.5")).toBeNull();
  });
});
