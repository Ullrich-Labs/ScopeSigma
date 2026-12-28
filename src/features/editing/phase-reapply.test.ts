import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EditingEstimateValues, EditingScopeValues, EditingSnapshot } from "@/contracts/editing";
import { reapplyScopeProposal } from "./phase-reapply";
import { reapplyEstimateProposal } from "./estimate-reapply";
import { EditingRequestError } from "./api";
import { ConflictPanel } from "./conflict-panel";

const phases = [
  { id: "p", revisionId: "r1", isCurrent: false },
  { id: "p", revisionId: "r2", isCurrent: true },
  { id: "q", revisionId: "q2", isCurrent: true },
] as EditingSnapshot["phases"];
const assignment = { resourceTypeId: "sw", phaseId: "p", phaseRevisionId: "r1", savedPhaseRevisionId: "r0", assignmentUnits: "0.2", sortOrder: 0 };

describe("phase-context conflict reapply", () => {
  it("retains a new work package draft and refreshes all phase-scoped requirements", () => {
    const original = { title: "", description: null, resourceAssignments: [] } as unknown as EditingScopeValues;
    const proposed = { ...original, title: "New work", description: "Keep this draft", resourceAssignments: [
      assignment,
      { ...assignment, resourceTypeId: "admin", assignmentUnits: null, sortOrder: 1 },
      { ...assignment, resourceTypeId: "service", phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: 2 },
    ] };
    const before = structuredClone(proposed);
    const result = reapplyScopeProposal(original, proposed, original, phases);
    expect(result).toEqual({ ...proposed, resourceAssignments: [
      { ...proposed.resourceAssignments[0], phaseRevisionId: "r2" },
      { ...proposed.resourceAssignments[1], phaseRevisionId: "r2" },
      proposed.resourceAssignments[2],
    ] });
    expect(proposed).toEqual(before);
  });
  it("retains a new estimate's calculator, inputs, lookups and hours while observing fresh phases", () => {
    const original: EditingEstimateValues = { modelVersionId: "", inputsJson: {}, lookupSetVersionIds: [], allocations: [] };
    const proposed: EditingEstimateValues = { modelVersionId: "m", lookupSetVersionIds: ["lookup"], inputsJson: { directEffortHours: "10" }, allocations: [
      { allocationTargetKey: "expected", phaseId: "p", phaseRevisionId: "r1", hours: "10", sortOrder: 0 },
      { allocationTargetKey: "expected", phaseId: "q", phaseRevisionId: "q1", hours: "0", sortOrder: 1 },
    ] };
    const result = reapplyEstimateProposal(original, proposed, original, phases);
    expect(result).toEqual({ ...proposed, allocations: [
      { ...proposed.allocations[0], phaseRevisionId: "r2" },
      { ...proposed.allocations[1], phaseRevisionId: "q2" },
    ] });
    expect(proposed.allocations[0]!.phaseRevisionId).toBe("r1");
  });
  it("offers creation recovery for a phase conflict without a saved owner revision", () => {
    const error = new EditingRequestError(409, { code: "STALE_REVISION", message: "The phase context changed.", retryable: false,
      details: { phaseId: "p", currentSnapshot: {} as EditingSnapshot } });
    const props = { error, original: {}, proposed: {}, current: null, onReload() {}, onReapply() {} };
    const markup = renderToStaticMarkup(createElement(ConflictPanel, { ...props, creating: true }));
    expect(markup).toContain("A phase changed while you were editing");
    expect(markup).toContain("This draft has not been saved yet");
    expect(markup).toContain("Reapply proposed changes</button>");
    expect(markup).not.toContain("has been retired");
    expect(markup).not.toContain("Reload current</button>");
    const busy = renderToStaticMarkup(createElement(ConflictPanel, { ...props, creating: true, busy: true }));
    expect(busy).toMatch(/disabled="">Reapply proposed changes/);
    // A missing saved owner is still unavailable, even if its conflict concerns a phase.
    const retired = renderToStaticMarkup(createElement(ConflictPanel, props));
    expect(retired).toContain("has been retired");
    expect(retired).not.toContain("Reapply proposed changes");
  });
  it("uses neutral creation guidance for a non-phase conflict without a saved owner", () => {
    const error = new EditingRequestError(409, { code: "STALE_REVISION", message: "The project changed.", retryable: false,
      details: { currentSnapshot: {} as EditingSnapshot } });
    const props = { error, original: {}, proposed: { title: "Unsaved draft" }, current: null, onReload() {}, onReapply() {} };
    const markup = renderToStaticMarkup(createElement(ConflictPanel, { ...props, creating: true }));
    expect(markup).toContain("This draft has not been saved yet");
    expect(markup).toContain("refresh the project to see the latest changes");
    expect(markup).not.toMatch(/has been retired|Reapply proposed changes/);
    expect(renderToStaticMarkup(createElement(ConflictPanel, props))).toContain("has been retired and cannot be edited again");
  });
  it("refreshes changed resource rows by stable phase ID and preserves unrelated current fields and saved evidence", () => {
    const original = { title: "Original", resourceAssignments: [assignment, { ...assignment, phaseId: "q", phaseRevisionId: "q1", sortOrder: 1 }] } as EditingScopeValues;
    const proposed = structuredClone(original);
    proposed.resourceAssignments[0]!.assignmentUnits = "0.4";
    const current = { ...structuredClone(original), title: "Concurrent title" };
    const result = reapplyScopeProposal(original, proposed, current, phases);
    expect(result.title).toBe("Concurrent title");
    expect(result.resourceAssignments[0]).toMatchObject({ phaseId: "p", phaseRevisionId: "r2", assignmentUnits: "0.4", savedPhaseRevisionId: "r0" });
    expect(result.resourceAssignments[1]).toEqual(original.resourceAssignments[1]);
    expect(proposed.resourceAssignments[0]!.phaseRevisionId).toBe("r1");
  });
  it("refreshes changed estimate allocation contexts and retains unchanged saved pins", () => {
    const original: EditingEstimateValues = { modelVersionId: "m", lookupSetVersionIds: [], inputsJson: { directEffortHours: "10" }, allocations: [
      { allocationTargetKey: "expected", phaseId: "p", phaseRevisionId: "r1", savedPhaseRevisionId: "r0", hours: "10", sortOrder: 0 },
      { allocationTargetKey: "expected", phaseId: "q", phaseRevisionId: "q1", hours: "0.000000", sortOrder: 1 },
    ] };
    const proposed = structuredClone(original), current = structuredClone(original);
    proposed.allocations[0]!.hours = "20"; proposed.allocations[1]!.hours = "0";
    current.inputsJson.directEffortHours = "20";
    const result = reapplyEstimateProposal(original, proposed, current, phases);
    expect(result.inputsJson.directEffortHours).toBe("20");
    expect(result.allocations[0]).toMatchObject({ phaseRevisionId: "r2", hours: "20", savedPhaseRevisionId: "r0" });
    expect(result.allocations[1]!.phaseRevisionId).toBe("q1");
  });
  it("explains phase conflicts separately from item conflicts", () => {
    const error = new EditingRequestError(409, { code: "STALE_REVISION", message: "The phase context changed.", retryable: false,
      details: { phaseId: "p", currentSnapshot: {} as EditingSnapshot } });
    const markup = renderToStaticMarkup(createElement(ConflictPanel, { error, original: {}, proposed: {}, current: {}, onReload() {}, onReapply() {} }));
    expect(markup).toContain("A phase changed while you were editing");
    expect(markup).toContain("latest phase dates and durations");
    expect(markup).not.toContain("This item changed");
  });
});
