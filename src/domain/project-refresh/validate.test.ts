import { describe, expect, it } from "vitest";
import { transferIssueCollector, type TransferIssue } from "@/domain/project-transfer/issues";
import { phaseMap, scopeMap } from "./units";
import { pid, refreshFixture, sid } from "./fixtures";
import { validateCandidate } from "./validate";
import type { CandidateScope } from "./types";

function candidate() {
  const doc = refreshFixture();
  const scope = new Map([...scopeMap(doc)].map(([ref, row]) => [ref, { ...row, lifecycleState: "ACTIVE" as const } as CandidateScope]));
  return { doc, scope, phases: phaseMap(doc) };
}
function errors(c: ReturnType<typeof candidate>, moves: string[] = []) {
  const result = { errors: [] as TransferIssue[], warnings: [] as TransferIssue[], truncatedIssueCount: 0 };
  validateCandidate(c.scope, c.phases, c.doc, moves, transferIssueCollector(result));
  return result.errors;
}

describe("refresh candidate integrity after combining independently valid sides", () => {
  it("accepts empty state and independent resources above 100%", () => {
    const c = candidate();
    c.scope.get(sid(4))!.data.resources = [{ resourceType: "SW", phase: pid(1), percent: "250" }, { resourceType: "SW", phase: pid(2), percent: "125" }];
    expect(errors(c)).toEqual([]);
    c.scope.clear(); c.phases.clear(); expect(errors(c)).toEqual([]);
  });
  it.each(["-0.000001", "0.0000001", "1000000000000"])("rejects duration %s outside storage bounds", value => {
    const c = candidate(); c.phases.get(pid(1))!.data.workingDurationMinutes = value;
    expect(errors(c)).toEqual([expect.objectContaining({ rule: "E22", id: `E22:phase:${pid(1)}`, message: "Value exceeds numeric storage bounds." })]);
  });
  it.each(["0", "-1", "0.000001", "10000000"])("rejects invalid independent FTE percent %s", value => {
    const c = candidate(); c.scope.get(sid(4))!.data.resources = [{ resourceType: "SW", phase: pid(1), percent: value }];
    expect(errors(c)).toEqual([expect.objectContaining({ rule: "E22", id: `E22:scope:${sid(4)}`, message: "Value exceeds numeric storage bounds." })]);
  });
  it("includes local moves in a merged hierarchy failure", () => {
    const c = candidate(); c.scope.get(sid(2))!.parent = sid(3); c.scope.get(sid(3))!.parent = sid(2);
    expect(errors(c, ["H → G"])).toContainEqual(expect.objectContaining({ rule: "E22", message: expect.stringContaining("ScopeΣ moves to review or undo: H → G") }));
  });
  it("rejects merged date reversal and incomplete external provenance", () => {
    const c = candidate(), p = c.phases.get(pid(1))!.data;
    p.startDate = "2026-02-02"; p.finishDate = "2026-02-01"; p.externalSource = "source";
    expect(errors(c)[0]).toMatchObject({ rule: "E22", messages: ["Phase finish precedes start.", "Phase external source and id must be given together."] });
  });
  it("rejects a merged group with an estimate or resource requirements", () => {
    const c = candidate();
    c.scope.get(sid(2))!.data.estimate = c.scope.get(sid(4))!.data.estimate;
    expect(errors(c)).toContainEqual(expect.objectContaining({ rule: "E22", message: expect.stringContaining("A GROUP cannot own") }));
  });
  it.each(["unresolved tag", "duplicate tag", "unresolved dimension", "duplicate dimension", "single-value dimension", "unresolved resource", "duplicate resource", "units without phase", "unresolved allocation", "duplicate allocation"])("rejects %s in the merged candidate", kind => {
    const c = candidate(), w = c.scope.get(sid(4))!.data;
    if (kind === "unresolved tag") w.tags = [{ category: "FEATURE", name: "Missing" }];
    if (kind === "duplicate tag") w.tags = [c.doc.tags![0]!, c.doc.tags![0]!];
    if (kind === "unresolved dimension") w.dimensionValues = [{ dimension: "foreign", value: "a" }];
    if (kind === "duplicate dimension") w.dimensionValues = [{ dimension: "machine", value: "a" }, { dimension: "machine", value: "a" }];
    if (kind === "single-value dimension") w.dimensionValues = [{ dimension: "machine", value: "a" }, { dimension: "machine", value: "b" }];
    if (kind === "unresolved resource") w.resources = [{ resourceType: "foreign" }];
    if (kind === "duplicate resource") w.resources = [{ resourceType: "SW", phase: pid(1) }, { resourceType: "SW", phase: pid(1) }];
    if (kind === "units without phase") w.resources = [{ resourceType: "SW", percent: "20" }];
    if (kind === "unresolved allocation") w.estimate!.phaseAllocation.rows[0]!.phase = "foreign";
    if (kind === "duplicate allocation") w.estimate!.phaseAllocation.rows.push({ ...w.estimate!.phaseAllocation.rows[0]! });
    expect(errors(c)).toContainEqual(expect.objectContaining({ rule: "E22", id: `E22:scope:${sid(4)}` }));
  });
  it("does not validate terminal retired associations as active candidate requirements", () => {
    const c = candidate(), w = c.scope.get(sid(4))!;
    w.lifecycleState = "RETIRED";
    w.data.resources = [{ resourceType: "historical", percent: "-1" }];
    w.data.estimate!.phaseAllocation.rows[0]!.phase = "historical";
    expect(errors(c)).toEqual([]);
  });
});
