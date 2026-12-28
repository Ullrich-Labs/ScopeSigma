import { describe, expect, it } from "vitest";
import type { ProjectTransferDocument, TransferEstimate, TransferGroup, TransferWorkPackage } from "@/contracts/project-transfer";
import { PERT_VERSION } from "@/domain/calculators/versions/261124-v1/pert";
import { transferIssueCollector } from "@/domain/project-transfer/issues";
import { analyzeProjectTransfer } from "@/domain/project-transfer/analyze";
import { planProjectRefresh, refreshIssueLimit } from "./plan";
import { identityClass } from "./identity";
import { estimateEqual, scopeMap } from "./units";
import { analyzeRefreshFile, fixtureIdentity, pid, refreshFixture, sid } from "./fixtures";
import type { RefreshIdentity, Resolutions, ScopeData } from "./types";

const work = (d: ProjectTransferDocument, n = 4) => scopeMap(d).get(sid(n))!.data as TransferWorkPackage;
function editNode(d: ProjectTransferDocument, n: number, change: (node: ScopeData & { children?: import("@/contracts/project-transfer").TransferScopeItem[] }) => void) {
  const pending: import("@/contracts/project-transfer").TransferScopeItem[] = [d.scope!]; while (pending.length) { const row = pending.pop()!; if (row.ref === sid(n)) change(row as ScopeData & { children?: import("@/contracts/project-transfer").TransferScopeItem[] }); if (row.type === "GROUP") pending.push(...row.children ?? []); }
}
function setup() { const base = refreshFixture(), local = structuredClone(base), file = structuredClone(base); return { base, local, file }; }
function plan(s: ReturnType<typeof setup>, resolutions: Resolutions = {}, changeIdentity?: (identity: RefreshIdentity) => void) { const identity = fixtureIdentity(s.base, s.local); changeIdentity?.(identity); return planProjectRefresh({ ...s, file: analyzeRefreshFile(s.file), identity, resolutions }); }
const rules = (p: ReturnType<typeof plan>) => p.errors.map(e => e.rule);

describe("refresh identity and base", () => {
  it("preserves duplicate-member E1 errors and leaves no refresh writes despite a separately parsed source", () => {
    const s = setup(), content = JSON.stringify(s.file).replace('"directEffortHours":', '"directEffortHours":"999","directEffortHours":'), raw = JSON.parse(content) as ProjectTransferDocument;
    const file = analyzeProjectTransfer(content, "sha", { estimates: "none", projectIdentity: "refresh", maxIssues: refreshIssueLimit(raw) });
    const p = planProjectRefresh({ ...s, file, source: raw.source, identity: fixtureIdentity(s.base, s.local) });
    expect(p.errors).toEqual([expect.objectContaining({ rule: "E1", message: 'Duplicate property "directEffortHours" in an object.' })]);
    expect(p.plan).toEqual({ vocabulary: {}, phases: [], scope: [], estimates: [], phaseRefs: [] }); expect(p.changes).toEqual([]);
  });
  it.each(["s-0192abcd-12ab-7cde", "s-0192abcd-12ab-7cde-8123-0123456789ag", "s-feed-bed", "s-2026-11-01", sid(999), pid(1), "x-0192abcd-12ab-7cde-8123-000000000001"])("fails closed for %s", ref => {
    const s = setup(); editNode(s.file, 4, n => { n.ref = ref; }); const p = plan(s); expect(p.errors).toContainEqual(expect.objectContaining({ rule: "E16", message: expect.stringContaining("new-") }));
  });
  it.each(["s-cell-plc", "new-x"])("adds file-local ref %s", ref => { const s = setup(); editNode(s.file, 4, n => { n.ref = ref; }); expect(plan(s).plan.scope.some(i => i.ref === ref && i.id === null)).toBe(true); });
  it("rejects retired-before-base identity and fixes root and origin", () => {
    const s = setup(), identity = fixtureIdentity(s.base, s.local); identity.scope.find(r => r.ref === sid(4))!.lifecycleState = "RETIRED";
    expect(identityClass(sid(4), "scope", new Set(), identity)).toBe("retired-before-base");
    s.file.scope!.ref = "new-root"; expect(rules(plan(s))).toContain("E18"); delete s.file.scope; expect(rules(plan(s))).toContain("E18");
    s.file.phases = []; expect(rules(plan(s))).toContain("E24");
  });
  it.each([undefined, 0, 100])("requires usable base %s", sequence => { const s = setup(); s.file.source!.changeSequence = sequence; expect(rules(plan(s))).toContain("E14"); });
  it("checks both plausibility windows and always warns when checking is impossible", () => {
    const s = setup();
    expect(rules(plan(s, {}, i => { i.baseReceipt!.createdAt = "2026-10-31T12:00:11Z"; }))).toContain("E14");
    expect(rules(plan(s, {}, i => { i.nextReceipt = { createdAt: "2026-10-31T11:57:59Z" }; }))).toContain("E14");
    expect(rules(plan(s, {}, i => { i.baseReceipt!.createdAt = "2026-10-31T12:00:10Z"; i.nextReceipt = { createdAt: "2026-10-31T11:58:00Z" }; }))).not.toContain("E14");
    delete s.file.source!.exportedAt; expect(plan(s).warnings).toContainEqual(expect.objectContaining({ id: "W13:/source", message: expect.stringContaining("impossible") }));
  });
  it("guards exact reapplication and warns about older-base additions", () => {
    const s = setup(); expect(rules(plan(s, {}, i => { i.sourceReferences = [`project-transfer:sha256:${"a".repeat(64)}`]; }))).toContain("E27");
    s.file.scope!.children!.push({ type: "GROUP", ref: "new-x", title: "New" }); expect(plan(s, {}, i => { i.refreshSequences = [6]; }).warnings.map(w => w.rule)).toContain("W12");
  });
  it("warns after a later refresh even when the file adds no entities", () => {
    const s = setup(), sequence = s.file.source!.changeSequence!;
    s.local.source!.changeSequence = sequence + 1;
    editNode(s.file, 4, n => { n.title = "File X"; });
    const p = plan(s, {}, i => { i.refreshSequences = [sequence + 1]; });
    expect(p.errors).toEqual([]);
    expect(p.warnings).toContainEqual(expect.objectContaining({
      id: "W12:/source", rule: "W12", path: "/source",
      message: "A refresh committed after this base. This file may repeat changes from that refresh, undo later edits back to it, or add items that duplicate items it added. Export again and start from the current state.",
    }));
  });
  it.each([false, true])("does not warn for refreshes at or before the base (adds entities: %s)", addsEntities => {
    const s = setup(), sequence = s.file.source!.changeSequence!;
    if (addsEntities) s.file.scope!.children!.push({ type: "GROUP", ref: "new-x", title: "New" });
    const p = plan(s, {}, i => { i.refreshSequences = [sequence - 1, sequence]; });
    expect(p.errors).toEqual([]);
    expect(p.warnings.map(w => w.rule)).not.toContain("W12");
  });
  it("guards D-113 including an unused vocabulary rename via the hook", () => {
    const s = setup(); s.base.tags!.push({ category: "UNUSED", name: "Unused" });
    expect(rules(plan(s))).not.toContain("E28"); expect(rules(plan(s, {}, i => { i.vocabularyChangedSince = true; }))).toContain("E28");
  });
  it("exempts an empty base from E24 after local phase additions", () => { const s = setup(); delete s.base.scope; s.base.phases = []; s.file = structuredClone(s.base); expect(rules(plan(s))).not.toContain("E24"); });
});

describe("refresh merge units", () => {
  it.each(["title", "outlineCode", "description", "discipline", "statusCode"] as const)("three-way scope %s", field => {
    const s = setup(); editNode(s.file, 4, n => { n[field] = "File"; }); expect(plan(s).plan.scope.find(w => w.ref === sid(4))!.target.data[field]).toBe("File");
    editNode(s.local, 4, n => { n[field] = "Local"; }); const p = plan(s); expect(p.conflicts.map(c => c.id)).toContain(`C:scope:${sid(4)}:${field}`); expect(rules(p)).toContain("E21");
    expect(plan(s, { [`C:scope:${sid(4)}:${field}`]: "FILE" }).plan.scope.find(w => w.ref === sid(4))!.target.data[field]).toBe("File");
    expect(plan(s, { [`C:scope:${sid(4)}:${field}`]: "LOCAL" }).noChanges).toBe(true);
    editNode(s.local, 4, n => { n[field] = "File"; }); expect(plan(s).noChanges).toBe(true);
  });
  it.each(["name", "phaseCode", "workingDurationMinutes", "calendarName", "notes"] as const)("three-way phase %s", field => {
    const s = setup(), value = field === "workingDurationMinutes" ? "100" : "File", local = field === "workingDurationMinutes" ? "200" : "Local";
    s.file.phases![0]![field] = value; expect(plan(s).plan.phases[0]!.target.data[field]).toBe(value);
    s.local.phases![0]![field] = local; expect(plan(s).conflicts.map(c => c.id)).toContain(`C:phase:${pid(1)}:${field}`);
  });
  it("merges explicit milestone edits and keeps saved values when the file omits them", () => {
    const s = setup();
    Object.assign(s.base.phases![0]!, { endsWithMilestone: true, milestoneLabel: "MHO" });
    s.local = structuredClone(s.base);
    s.file.phases![0]!.name = "Design extended";
    expect(plan(s).plan.phases[0]?.target.data).toMatchObject({ endsWithMilestone: true, milestoneLabel: "MHO" });
    Object.assign(s.file.phases![0]!, { endsWithMilestone: false, milestoneLabel: null });
    expect(plan(s).plan.phases[0]?.target.data).toMatchObject({ endsWithMilestone: false, milestoneLabel: null });
  });
  it("requires a fresh export when a file includes a phase removed after its base", () => {
    const s = setup(), removed = s.local.phases!.pop()!;
    const markRetired = (identity: RefreshIdentity) => identity.phases.push({
      ref: removed.ref, id: removed.ref.slice(2), revisionId: "retired-phase-revision",
      revisionNumber: 2, lifecycleState: "RETIRED", parent: null, sortOrder: 1,
    });
    expect(rules(plan(s, {}, markRetired))).toContain("E17");
    s.file.phases!.pop();
    expect(rules(plan(s, {}, markRetired))).not.toContain("E19");
  });
  it("merges phase dates and external ids as indivisible pairs", () => {
    const s = setup(); s.base.phases![0]!.startDate = "2026-01-01"; s.base.phases![0]!.finishDate = "2026-01-10"; s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    s.local.phases![0]!.startDate = "2026-01-08"; s.file.phases![0]!.finishDate = "2026-01-05";
    expect(plan(s).conflicts.map(c => c.id)).toContain(`C:phase:${pid(1)}:dates`);
    s.file.phases![0]!.externalSource = "A"; s.file.phases![0]!.externalId = "1"; s.local.phases![0]!.externalSource = "B"; s.local.phases![0]!.externalId = "2";
    expect(plan(s).conflicts.map(c => c.id)).toContain(`C:phase:${pid(1)}:external`);
  });
  it("merges tags per element and dimensions per set", () => {
    const s = setup(); editNode(s.file, 4, n => { n.tags = s.file.tags; n.dimensionValues = [{ dimension: "machine", value: "a" }]; });
    editNode(s.local, 4, n => { n.dimensionValues = [{ dimension: "machine", value: "b" }]; });
    const p = plan(s); expect(p.conflicts.map(c => c.id)).toEqual([`C:scope:${sid(4)}:dimension:machine`]);
    expect(p.plan.scope.find(w => w.ref === sid(4))!.target.data.tags).toEqual(s.file.tags);
  });
  it("compares resources numerically, independent of row order", () => {
    const s = setup(); editNode(s.base, 4, n => { n.resources = [{ resourceType: "SW", phase: pid(1), percent: "20" }, { resourceType: "SW", phase: pid(2), percent: "30" }]; }); s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    editNode(s.file, 4, n => { n.resources!.reverse(); n.resources![1]!.percent = "20.00"; }); expect(plan(s).noChanges).toBe(true);
    editNode(s.file, 4, n => { n.resources![1]!.percent = "50"; }); editNode(s.local, 4, n => { n.resources![0]!.percent = "40"; }); expect(plan(s).conflicts.map(c => c.id)).toContain(`C:scope:${sid(4)}:resource:SW|${pid(1)}`);
  });
  it("treats post-base entities as two-way and drops stale resolution ids", () => {
    const s = setup(); editNode(s.base, 2, n => { n.children = []; }); editNode(s.file, 4, n => { n.title = "File"; }); const p = plan(s, { old: "FILE" });
    expect(p.conflicts.map(c => c.id)).toContain(`C:scope:${sid(4)}:title`); expect(p.ignoredResolutions).toEqual([{ id: "old", choice: "FILE", reason: "no longer a conflict" }]);
  });
  it("flattens rename, move, tags and resources into one scope revision", () => {
    const s = setup(); let node: TransferWorkPackage; editNode(s.file, 2, n => { node = n.children!.pop()! as TransferWorkPackage; }); editNode(s.file, 3, n => { n.children!.push(node!); }); editNode(s.file, 4, n => { n.title = "Changed"; n.tags = s.file.tags; n.resources = [{ resourceType: "SW", phase: pid(1), percent: "20" }]; });
    expect(plan(s).plan.scope.filter(w => w.ref === sid(4))).toHaveLength(1);
  });
});

describe("refresh estimates and historical equality", () => {

  it("D-119 carries unchanged bypass inputs over, but rejects a new or changed estimate", () => {
    const s = setup();
    editNode(s.base, 4, n => { n.estimate = { model: "legacy_psp", calculatorVersion: "260722-v2", inputs: { workPackageType: "", sizeOrDirectHours: "Q", commercialMode: "EFFORT_DRIVEN" },
      phaseAllocation: { mode: "HOURS", rows: [] }, calculated: { expectedEffortHours: "0", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "0" } }; });
    s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    expect(plan(s).errors).toEqual([]); expect(plan(s).noChanges).toBe(true);
    editNode(s.file, 4, n => { n.title = "Scope only"; });
    expect(plan(s).errors).toEqual([]); expect(plan(s).plan.estimates).toEqual([]);
    editNode(s.file, 4, n => { Object.assign(n.estimate!.inputs, { overheadHours: "1" }); });
    expect(rules(plan(s))).toContain("E10");
    editNode(s.local, 4, n => { Object.assign(n.estimate!.inputs, { overheadHours: "2" }); });
    expect(plan(s).conflicts.map(c => c.id)).toContain(`C:scope:${sid(4)}:estimate`);
    expect(rules(plan(s, { [`C:scope:${sid(4)}:estimate`]: "LOCAL" }))).not.toContain("E10");
    const fresh = setup(); editNode(fresh.file, 4, n => { n.ref = "new-bypass"; n.estimate = work(s.base).estimate; });
    expect(rules(plan(fresh))).toContain("E10");
  });
  it("does not recalculate unchanged old inputs even when the current calculator rejects them", () => {
    const s = setup(); editNode(s.base, 4, n => { n.estimate!.calculatorVersion = "260722-v1"; (n.estimate!.inputs as { directEffortHours: string }).directEffortHours = "10.00000001"; }); s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    editNode(s.file, 4, n => { delete n.estimate!.calculatorVersion; }); const p = plan(s); expect(p.noChanges).toBe(true); expect(p.warnings.map(w => w.rule)).toEqual(["W13"]); expect(p.errors).toEqual([]);
  });
  it("compares decimals and PERCENT allocations against each stored side", () => {
    const s = setup(); editNode(s.file, 4, n => { n.estimate!.phaseAllocation = { mode: "PERCENT", rows: [{ phase: pid(1), value: "100" }] }; (n.estimate!.inputs as { directEffortHours: string }).directEffortHours = "10.0"; }); expect(plan(s).noChanges).toBe(true);
    const e = work(s.file).estimate!, side = structuredClone(work(s.base).estimate!); side.calculated!.expectedEffortHours = "20"; side.phaseAllocation.rows[0]!.value = "20"; expect(estimateEqual(e, side)).toBe(true);
  });
  it.each(["percent", "duplicate"])("checks allocation structure on unchanged estimates: %s", kind => {
    const s = setup(); editNode(s.file, 4, n => { if (kind === "percent") n.estimate!.phaseAllocation = { mode: "PERCENT", rows: [{ phase: pid(1), value: "10" }] }; else n.estimate!.phaseAllocation.rows.push({ phase: pid(1), value: "0" }); }); expect(rules(plan(s))).toContain("E8");
  });
  it("warns about calculated-only edits, but not a later local re-estimate", () => {
    const s = setup(); editNode(s.file, 4, n => { n.estimate!.calculated!.quotedEffortHours = "99"; }); const p = plan(s); expect(p.noChanges).toBe(true); expect(p.warnings.map(w => w.rule)).toContain("W11");
    s.file = structuredClone(s.base); editNode(s.local, 4, n => { (n.estimate!.inputs as { directEffortHours: string }).directEffortHours = "20"; n.estimate!.calculated!.expectedEffortHours = "20"; n.estimate!.phaseAllocation.rows[0]!.value = "20"; }); expect(plan(s).noChanges).toBe(true); expect(plan(s).warnings.map(w => w.rule)).toEqual(["W13"]);
  });
  it("resolves changed estimates with W3 and redistribution", () => {
    const s = setup(); editNode(s.file, 4, n => { (n.estimate!.inputs as { directEffortHours: string }).directEffortHours = "20"; }); const p = plan(s);
    expect(p.errors).toEqual([]); expect(p.warnings.map(w => w.rule)).toContain("W3"); expect(p.plan.estimates[0]!.target!.allocations[0]!.hours).toBe("20.000000");
  });
  it("detects a local replacement identity despite equal values and FILE creates a new estimate against a retired one", () => {
    const s = setup(); editNode(s.file, 4, n => { delete n.estimate!.calculated; n.estimate!.phaseAllocation.mode = "PERCENT"; n.estimate!.phaseAllocation.rows[0]!.value = "100"; (n.estimate!.inputs as { directEffortHours: string }).directEffortHours = "20"; });
    expect(plan(s, {}, i => { i.localEstimates[0]!.id = "replacement"; }).conflicts.map(c => c.id)).toContain(`C:scope:${sid(4)}:estimate`);
    editNode(s.local, 4, n => { delete n.estimate; }); const p = plan(s, { [`C:scope:${sid(4)}:estimate`]: "FILE" }, i => { i.localEstimates.push({ ...i.baseEstimates[0]!, lifecycleState: "RETIRED" }); i.allocations.push({ scopeRef: sid(4), target: "direct_hours/direct_effort", phase: pid(1), pin: "retired-pin", basisType: "HOURS", basisValue: "20", hours: "20" }); });
    expect(p.plan.estimates[0]!.id).toBeNull(); expect(p.plan.estimates[0]!.allocationPins).toEqual([null]);
  });
  it("removal is unsupported only while the candidate removes a locally active estimate", () => { const s = setup(); editNode(s.file, 4, n => { delete n.estimate; }); expect(rules(plan(s))).toContain("E19"); editNode(s.local, 4, n => { delete n.estimate; }); expect(plan(s).noChanges).toBe(true); });
});

describe("refresh retirements, governance and candidate validation", () => {
  it("warns for plain retirement and retires its estimate, leaving retired keys intact", () => {
    const s = setup(); editNode(s.file, 3, n => { n.children = []; }); const p = plan(s); expect(p.warnings.map(w => w.id)).toContain("W7:/summary"); expect(p.plan.estimates).toContainEqual(expect.objectContaining({ ref: sid(5), retired: true }));
  });
  it("sort-only changes do not conflict on existence; material changes do", () => {
    const s = setup(); editNode(s.file, 3, n => { n.children = []; }); expect(plan(s, {}, i => { i.scope.find(r => r.ref === sid(5))!.sortOrder = 100; }).conflicts).toEqual([]);
    editNode(s.local, 5, n => { n.title = "Local"; }); expect(plan(s).conflicts.map(c => c.id)).toContain(`C:scope:${sid(5)}:existence`);
  });
  it("handles local additions through the removed G -> N -> H bridge in one subtree", () => {
    const s = setup(); s.base.scope!.children = [{ ref: sid(2), type: "GROUP", title: "G", children: [{ ref: sid(3), type: "GROUP", title: "H" }] }]; s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    editNode(s.local, 2, n => { const h = n.children!.pop()!; n.children = [{ ref: sid(9), type: "GROUP", title: "N", children: [h] }]; }); s.file.scope!.children = [];
    const p = plan(s); expect(p.conflicts).toHaveLength(1); expect(p.conflicts[0]!.affectedItems).toEqual([sid(2), sid(9), sid(3)]);
    expect(plan(s, { [p.conflicts[0]!.id]: "FILE" }).plan.scope.filter(r => r.target.lifecycleState === "RETIRED")).toHaveLength(3);
    expect(plan(s, { [p.conflicts[0]!.id]: "LOCAL" }).noChanges).toBe(true);
  });
  it("governs exactly parent/order conflicts and normalizes bulk resolutions", () => {
    const s = setup(); let x: TransferWorkPackage;
    editNode(s.local, 2, n => { x = n.children!.pop()! as TransferWorkPackage; }); editNode(s.local, 3, n => { n.children!.push(x!); });
    editNode(s.file, 2, n => { x = n.children!.pop()! as TransferWorkPackage; }); editNode(s.file, 6, n => { n.children = [x!]; }); s.file.scope!.children = s.file.scope!.children!.filter(n => n.ref !== sid(3));
    const p = plan(s), existence = `C:scope:${sid(3)}:existence`, parent = `C:scope:${sid(4)}:parent`;
    expect(p.conflicts.find(c => c.id === parent)!.governedBy).toBe(existence);
    const allFile = Object.fromEntries(p.conflicts.map(c => [c.id, "FILE" as const])), q = plan(s, allFile);
    expect(q.errors).toEqual([]); expect(q.resolutions).not.toHaveProperty(parent); expect(q.ignoredResolutions).toContainEqual(expect.objectContaining({ id: parent }));
    expect(q.plan.scope.find(r => r.ref === sid(4))!.target.parent).toBe(sid(6));
    const local = plan(s, { [existence]: "LOCAL" }); expect(local.conflicts.find(c => c.id === parent)!.required).toBe(true); expect(rules(local)).toContain("E21");
    expect(plan(s, q.resolutions).plan).toEqual(q.plan);
    expect(local.conflicts.map(c => c.id)).toEqual(p.conflicts.map(c => c.id));
  });
  it("keeps locally retired items, warns on file changes and rejects new children after resolution", () => {
    const s = setup(); editNode(s.local, 3, n => { n.children = []; }); s.local.scope!.children = s.local.scope!.children!.filter(n => n.ref !== sid(3));
    editNode(s.file, 3, n => { n.title = "File"; n.children!.push({ ref: "new-child", type: "GROUP", title: "New child" }); });
    const p = plan(s, {}, i => { i.scope.push({ ref: sid(3), id: sid(3).slice(2), revisionId: "retired", revisionNumber: 2, parent: sid(1), sortOrder: 1, lifecycleState: "RETIRED", nodeType: "GROUP", title: "G" }, { ref: sid(5), id: sid(5).slice(2), revisionId: "retired-y", revisionNumber: 2, parent: sid(3), sortOrder: 0, lifecycleState: "RETIRED", nodeType: "WORK_PACKAGE", title: "Y" }); });
    expect(p.warnings.map(w => w.rule)).toContain("W9"); expect(rules(p)).toContain("E20");
  });
  it("ADR-090: a file without actualEffortHours does not raise W9 for an unchanged item retired after the export", () => {
    const s = setup(); editNode(s.base, 5, n => { (n as TransferWorkPackage).actualEffortHours = null; }); s.file = structuredClone(s.base); editNode(s.file, 5, n => { delete (n as TransferWorkPackage).actualEffortHours; });
    editNode(s.local, 3, n => { n.children = []; });
    const p = plan(s, {}, i => { i.scope.push({ ref: sid(5), id: sid(5).slice(2), revisionId: "retired-y", revisionNumber: 2, parent: sid(3), sortOrder: 0, lifecycleState: "RETIRED", nodeType: "WORK_PACKAGE", title: "Y" }); });
    expect(p.warnings.map(w => w.rule)).not.toContain("W9");
    editNode(s.file, 5, n => { (n as TransferWorkPackage).actualEffortHours = "4"; });
    expect(plan(s, {}, i => { i.scope.push({ ref: sid(5), id: sid(5).slice(2), revisionId: "retired-y", revisionNumber: 2, parent: sid(3), sortOrder: 0, lifecycleState: "RETIRED", nodeType: "WORK_PACKAGE", title: "Y" }); }).warnings.map(w => w.rule)).toContain("W9");
  });
  it("ADR-090: never drops a file actual effort on an item that became a group locally", () => {
    const s = setup(); editNode(s.local, 4, n => { n.type = "GROUP"; delete n.estimate; delete (n as TransferWorkPackage).actualEffortHours; n.children = []; }); editNode(s.base, 4, n => { delete n.estimate; (n as TransferWorkPackage).actualEffortHours = null; });
    s.file = structuredClone(s.base); editNode(s.file, 4, n => { (n as TransferWorkPackage).actualEffortHours = "3"; });
    const p = plan(s);
    expect(p.errors.some(e => e.rule === "E19" && /actual effort/.test(e.message))).toBe(true);
  });
  it("rejects phase removal, node type changes and dimension cardinality changes", () => {
    const s = setup(); s.file.phases!.pop(); expect(rules(plan(s))).toContain("E19"); s.file = structuredClone(s.base); editNode(s.file, 6, n => { n.type = "WORK_PACKAGE"; }); expect(rules(plan(s))).toContain("E19");
    s.file = structuredClone(s.base); s.file.dimensions![0]!.isMultiValue = true; expect(rules(plan(s))).toContain("E19");
  });
  it("keeps local node type changes and validates GROUP estimate/resource ownership after merging", () => {
    const s = setup(); editNode(s.local, 4, n => { n.type = "GROUP"; delete n.estimate; n.children = []; }); editNode(s.base, 4, n => { delete n.estimate; }); s.file = structuredClone(s.base);
    expect(plan(s).noChanges).toBe(true); editNode(s.file, 4, n => { n.resources = [{ resourceType: "SW", phase: pid(1), percent: "20" }]; }); expect(rules(plan(s))).toContain("E22");
  });
  it("detects a cycle caused by independent moves and names the local move", () => {
    const s = setup(); s.base.scope!.children = [{ ref: sid(2), type: "GROUP", title: "H" }, { ref: sid(3), type: "GROUP", title: "G" }]; s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    const h = s.local.scope!.children!.shift()!; (s.local.scope!.children![0] as TransferGroup).children = [h];
    const g = s.file.scope!.children!.pop()!; (s.file.scope!.children![0] as TransferGroup).children = [g];
    expect(plan(s).errors).toContainEqual(expect.objectContaining({ rule: "E22", message: expect.stringContaining(`ScopeΣ moves to review or undo: ${sid(2)}`) }));
  });
  it("adds vocabulary, keeps labels, and warns about identity loss", () => {
    const s = setup(); s.file.resourceTypes![0]!.name = "Different"; s.file.resourceTypes!.push({ key: "sw", name: "New software" }); editNode(s.file, 3, n => { n.children = [{ ref: "new-y", type: "WORK_PACKAGE", title: "Y", outlineCode: "2" }]; });
    const p = plan(s); expect(p.warnings.map(w => w.rule)).toEqual(expect.arrayContaining(["W10", "W1", "W8", "W5", "W7"])); expect(p.plan.vocabulary.resourceTypes).toEqual([{ key: "sw", name: "New software" }]);
  });
  it("preserves association pins for unchanged values in a changed owner revision", () => {
    const s = setup(); editNode(s.base, 4, n => { n.resources = [{ resourceType: "SW", phase: pid(1), percent: "20" }]; }); s.local = structuredClone(s.base); s.file = structuredClone(s.base); editNode(s.file, 4, n => { n.title = "Renamed"; }); s.file.phases![0]!.name = "New phase";
    const p = plan(s, {}, i => { i.resources.push({ scopeRef: sid(4), resourceType: "SW", phase: pid(1), pin: "saved-pin", units: "0.2" }); }); expect(p.plan.scope.find(r => r.ref === sid(4))!.resourcePins).toEqual(["saved-pin"]);
  });
  it("caps issues at the expanded refresh limit and blocks truncation", () => {
    const result = { errors: [], warnings: [], truncatedIssueCount: 0 }, issue = transferIssueCollector(result, 3);
    for (let i = 0; i < 5; i++) issue("W2", `/items/${i}`, "warning"); expect(result.truncatedIssueCount).toBe(3); expect(result.errors).toContainEqual(expect.objectContaining({ id: "E13:/issues" }));
    expect(refreshIssueLimit(refreshFixture())).toBeGreaterThan(22500);
  });
});

describe("refresh complete candidate and placement edges", () => {
  it("preserves tied keys and returns noChanges", () => {
    const s = setup(), p = plan(s, {}, i => { i.scope.filter(r => r.parent === sid(1)).forEach(r => { r.sortOrder = 0; }); });
    expect(p.noChanges).toBe(true); expect(p.plan.scope).toEqual([]);
  });
  it("keeps a local reorder and inserts a file addition after its file predecessor", () => {
    const s = setup(); s.local.scope!.children = [...s.local.scope!.children!].reverse(); s.file.scope!.children!.splice(1, 0, { ref: "new-group", type: "GROUP", title: "New group" });
    const p = plan(s); expect(p.errors).toEqual([]); const added = p.plan.scope.find(r => r.ref === "new-group")!;
    expect(added.target.sortOrder).toBeGreaterThan(2); expect(p.plan.scope.filter(r => r.id)).toEqual([]);
  });
  it("applies a file reorder and conflicts when both sides reorder differently", () => {
    const s = setup(); s.file.scope!.children = [...s.file.scope!.children!].reverse(); expect(plan(s).plan.scope).toHaveLength(2);
    const [a, b, c] = s.local.scope!.children!; s.local.scope!.children = [b!, a!, c!]; const p = plan(s); expect(p.conflicts.map(c => c.id)).toContain(`C:children:${sid(1)}`);
    expect(plan(s, { [`C:children:${sid(1)}`]: "LOCAL" }).noChanges).toBe(true);
  });
  it("validates a combined depth that neither side has alone", () => {
    const s = setup();
    const chain = (start: number) => { const top: TransferGroup = { ref: sid(start), type: "GROUP", title: "Chain" }; let tail = top;
      for (let i = 1; i < 33; i++) { const next: TransferGroup = { ref: sid(start + i), type: "GROUP", title: "Chain" }; tail.children = [next]; tail = next; } return { top, tail }; };
    const a = chain(100), b = chain(200), pivot: TransferGroup = { ref: sid(300), type: "GROUP", title: "Pivot" };
    s.base.scope!.children = [a.top, b.top, pivot]; s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    const localB = s.local.scope!.children!.splice(1, 1)[0]!; (s.local.scope!.children![1] as TransferGroup).children = [localB];
    const filePivot = s.file.scope!.children!.pop()!; let tail = s.file.scope!.children![0] as TransferGroup; while (tail.children?.length) tail = tail.children[0] as TransferGroup; tail.children = [filePivot];
    expect(plan(s).errors).toContainEqual(expect.objectContaining({ rule: "E22", message: expect.stringContaining("depth exceeds 64") }));
  });
  it("a local parent choice avoids E20 for the file's move under a retired parent", () => {
    const s = setup(); let x: import("@/contracts/project-transfer").TransferScopeItem;
    editNode(s.local, 2, n => { x = n.children!.pop()!; }); editNode(s.local, 6, n => { n.children = [x!]; }); s.local.scope!.children = s.local.scope!.children!.filter(n => n.ref !== sid(3));
    editNode(s.file, 2, n => { x = n.children!.pop()!; }); editNode(s.file, 3, n => { n.children!.push(x!); });
    const retired = (i: RefreshIdentity) => { i.scope.push({ ref: sid(3), id: sid(3).slice(2), revisionId: "retired", revisionNumber: 2, parent: sid(1), sortOrder: 1, lifecycleState: "RETIRED", nodeType: "GROUP", title: "G" }, { ref: sid(5), id: sid(5).slice(2), revisionId: "retired-y", revisionNumber: 2, parent: sid(3), sortOrder: 0, lifecycleState: "RETIRED", nodeType: "WORK_PACKAGE", title: "Y" }); };
    expect(rules(plan(s, { [`C:scope:${sid(4)}:parent`]: "FILE" }, retired))).toContain("E20");
    expect(rules(plan(s, { [`C:scope:${sid(4)}:parent`]: "LOCAL" }, retired))).not.toContain("E20");
  });
  it("unchanged colliding vocabulary gives no extra warning", () => {
    const s = setup(); s.base.resourceTypes!.push({ key: "sw", name: "software" }); s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    expect(plan(s).warnings.map(w => w.id)).toEqual(["W13:/source"]); expect(plan(s).noChanges).toBe(true);
  });
  it("numeric canonicalization does not overwrite exact string inputs", () => {
    const s = setup(), a = work(s.base).estimate!, b = structuredClone(a); expect(estimateEqual(a, b)).toBe(true);
    if (a.model === "direct_hours" && b.model === "direct_hours") { a.inputs.sourceFormula = "01"; b.inputs.sourceFormula = "1"; expect(estimateEqual(a, b)).toBe(false); }
  });
  it("a new phase resembling an existing phase raises W8", () => { const s = setup(); s.file.phases!.push({ ref: "new-phase", name: "Design" }); expect(plan(s).warnings.map(w => w.id)).toContain("W8:phase:new-phase"); });
  it("reports E17 through the planner for an identity retired before the base", () => {
    const s = setup(); editNode(s.base, 2, n => { n.children = []; }); editNode(s.local, 2, n => { n.children = []; });
    const p = plan(s, {}, i => { i.scope.push({ ref: sid(4), id: sid(4).slice(2), revisionId: "retired", revisionNumber: 2, parent: sid(2), sortOrder: 0, lifecycleState: "RETIRED", nodeType: "WORK_PACKAGE", title: "X" }); }); expect(rules(p)).toContain("E17");
  });
  it("keeps allocation pins for unchanged rows and repins changed rows in a new estimate revision", () => {
    const s = setup(); editNode(s.file, 4, n => { n.estimate = { model: "direct_hours", inputs: { directEffortHours: "15", commercialMode: "FIXED", commercialBufferRate: "0" }, phaseAllocation: { mode: "HOURS", rows: [{ phase: pid(1), value: "10" }, { phase: pid(2), value: "5" }] } }; });
    const p = plan(s, {}, i => { i.allocations = [{ scopeRef: sid(4), target: "direct_hours/direct_effort", phase: pid(1), pin: "saved", basisType: "HOURS", basisValue: "10.0", hours: "10" }]; }); expect(p.plan.estimates[0]!.allocationPins).toEqual(["saved", null]);
  });
});
it("shows W2, W3, W4 and W8 for 4,999 rows plus phase/vocabulary warnings without truncation", () => {
  const s = setup(); s.base.scope!.children = []; s.base.phases![0]!.children = [{ ref: pid(3), name: "Child phase" }];
  s.local = structuredClone(s.base); s.file = structuredClone(s.base);
  const template = { type: "WORK_PACKAGE" as const, title: "Identity check", outlineCode: "same", estimate: { model: "direct_hours" as const, inputs: { directEffortHours: "10", commercialMode: "FIXED" as const, commercialBufferRate: "0" }, calculatorVersion: "260722-v1", calculated: { expectedEffortHours: "1", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "1" }, phaseAllocation: { mode: "HOURS" as const, rows: [{ phase: pid(1), value: "1" }] } } };
  s.local.scope!.children = Array.from({ length: 4999 }, (_, i) => ({ ...template, ref: sid(100 + i) }));
  s.file.scope!.children = Array.from({ length: 4999 }, (_, i) => ({ ...template, ref: `new-${i}` }));
  s.file.phases!.push({ ref: "new-phase", name: "Design" }); s.file.resourceTypes!.push({ key: "sw", name: "Software" });
  const p = plan(s); expect(p.truncatedIssueCount).toBe(0); expect(p.warnings).toHaveLength(4999 * 4 + 3);
  for (const rule of ["W2", "W3", "W4", "W8"]) expect(p.warnings.filter(w => w.rule === rule && w.id.includes("scope:"))).toHaveLength(4999);
});

it("never conflicts on post-base tag memberships", () => {
  const s = setup(); editNode(s.base, 2, n => { n.children = []; }); editNode(s.local, 4, n => { n.tags = s.local.tags; });
  const p = plan(s); expect(p.conflicts).toEqual([]); expect(p.noChanges).toBe(true);
});
it("rejects numeric overflow even when large signed components cancel to a valid total", () => {
  const s = setup(); editNode(s.file, 4, n => { n.estimate = { model: "legacy_psp", inputs: { workPackageType: "Robot task", sizeOrDirectHours: "999999999999", novelty: "999999999999", selectedEffortOverride: { hours: "10", reason: "Bounded result with huge cancelled components", sourceFormula: null }, commercialMode: "FIXED", commercialBufferRate: "0" }, phaseAllocation: { mode: "PERCENT", rows: [{ phase: pid(1), value: "100" }] } }; });
  expect(plan(s).errors).toContainEqual(expect.objectContaining({ rule: "E10", message: expect.stringContaining("NUMERIC(18,6)") }));
});
it("rejects vocabulary sort-key overflow before commit", () => {
  const s = setup(); s.file.resourceTypes!.push({ key: "PLC", name: "PLC" });
  const p = plan(s, {}, i => { i.resourceTypes = [{ key: "SW", id: "SW", sortOrder: 2147483647 }]; }); expect(p.errors).toContainEqual(expect.objectContaining({ rule: "E22", path: "/resourceTypes" }));
});
it("preserves every file issue path and the omitted-message count", () => {
  const s = setup(); editNode(s.file, 4, n => { n.estimate!.phaseAllocation.rows = Array.from({ length: 50 }, (_, i) => ({ phase: `missing-${i}`, value: "0" })); });
  const file = analyzeRefreshFile(s.file), p = plan(s), original = file.errors.find(e => e.rule === "E4")!, copy = p.errors.find(e => e.rule === "E4")!;
  expect(original.truncatedMessageCount).toBeGreaterThan(0); expect(copy.truncatedMessageCount).toBe(original.truncatedMessageCount); expect(copy.paths).toEqual(original.paths);
});

describe("review regressions", () => {
  it.each(["insertion", "reorder"])("revises local-only phases when %s changes their keys", scenario => {
    const s = setup(), a = s.base.phases![0]!, b = s.base.phases![1]!, n = { ref: pid(3), name: "Local N" };
    s.local.phases = scenario === "insertion" ? [a, n, b] : [a, b, n];
    s.file.phases = scenario === "insertion" ? [a, { ref: "new-phase-x", name: "File X" }, b] : [b, a];
    const p = plan(s); expect(p.errors).toEqual([]);
    const expected = scenario === "insertion" ? [[b.ref, 3], [n.ref, 2], ["new-phase-x", 1]] : [[a.ref, 2], [b.ref, 0], [n.ref, 1]];
    expect(p.plan.phases.map(r => [r.ref, r.target.sortOrder]).sort()).toEqual(expected.sort());
    expect(p.plan.phases.find(r => r.ref === n.ref)!.revisionNumber).toBe(2);
  });
  it("keeps a conflict when both sides move an existing member into different sibling positions", () => {
    const s = setup(), localX = (s.local.scope!.children![0] as TransferGroup).children!.pop()!, fileX = (s.file.scope!.children![0] as TransferGroup).children!.pop()!;
    (s.local.scope!.children![1] as TransferGroup).children!.unshift(localX); (s.file.scope!.children![1] as TransferGroup).children!.push(fileX);
    expect(plan(s).conflicts.map(c => c.id)).toContain(`C:children:${sid(3)}`);
  });
  it("keeps local-only scope rows independent while renumbering", () => {
    const s = setup(), [a, b] = s.base.scope!.children!; s.base.scope!.children = [a!, b!];
    s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    s.local.scope!.children!.splice(1, 0, { ref: sid(9), type: "GROUP", title: "Local N" });
    s.file.scope!.children!.splice(1, 0, { ref: "new-group-x", type: "GROUP", title: "File X" });
    const p = plan(s); expect(p.errors).toEqual([]);
    expect(p.plan.scope.map(r => [r.ref, r.target.sortOrder]).sort()).toEqual([[b!.ref, 3], [sid(9), 2], ["new-group-x", 1]].sort());
  });
  it("checks empty file allocations even when the estimate is kept LOCAL", () => {
    const s = setup(); editNode(s.local, 4, n => { n.estimate!.inputs = { directEffortHours: "20", commercialMode: "FIXED", commercialBufferRate: "0" }; n.estimate!.calculated!.expectedEffortHours = "20"; n.estimate!.phaseAllocation.rows[0]!.value = "20"; });
    editNode(s.file, 4, n => { n.title = "File title"; n.estimate!.phaseAllocation.rows = []; });
    const p = plan(s, { [`C:scope:${sid(4)}:estimate`]: "LOCAL" });
    expect(p.errors).toContainEqual(expect.objectContaining({ id: `E8:scope:${sid(4)}` }));
    expect(p.plan.estimates).toEqual([]); expect(p.plan.scope.map(r => r.ref)).toEqual([sid(4)]);
  });
  it("accepts zero-effort empty rows when file equals local despite a positive base", () => {
    const s = setup(); editNode(s.local, 4, n => { n.estimate!.inputs = { directEffortHours: "0", commercialMode: "FIXED", commercialBufferRate: "0" }; n.estimate!.calculated = { expectedEffortHours: "0", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "0" }; n.estimate!.phaseAllocation.rows = []; });
    editNode(s.file, 4, n => { n.estimate = structuredClone(work(s.local).estimate); });
    const p = plan(s); expect(p.errors).toEqual([]); expect(p.noChanges).toBe(true);
  });
  it("checks empty file allocations on locally retired work packages", () => {
    const s = setup(); editNode(s.local, 2, n => { n.children = []; }); editNode(s.file, 4, n => { n.estimate!.phaseAllocation.rows = []; });
    const p = plan(s, {}, i => { i.scope.push({ ref: sid(4), id: sid(4).slice(2), revisionId: "retired", revisionNumber: 2, parent: sid(2), sortOrder: 0, lifecycleState: "RETIRED", nodeType: "WORK_PACKAGE", title: "X" }); });
    expect(rules(p)).toContain("E8"); expect(p.plan.estimates).toEqual([]);
  });
  it("uses local effort for empty allocations on work packages absent at the base", () => {
    const s = setup(); editNode(s.base, 2, n => { n.children = []; }); editNode(s.file, 4, n => { n.estimate!.phaseAllocation.rows = []; });
    expect(rules(plan(s, { [`C:scope:${sid(4)}:estimate`]: "LOCAL" }))).toContain("E8");
  });
  it("allows empty allocations when the compared effort is zero", () => {
    const s = setup(); editNode(s.base, 4, n => { n.estimate!.inputs = { directEffortHours: "0", commercialMode: "FIXED", commercialBufferRate: "0" }; n.estimate!.calculated = { expectedEffortHours: "0", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "0" }; n.estimate!.phaseAllocation.rows = []; }); s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    expect(plan(s).errors).toEqual([]); expect(plan(s).noChanges).toBe(true);
  });
  it("checks new-dimension value collisions and counts every added value", () => {
    const s = setup(); s.file.dimensions!.push({ key: "new-dimension", name: "New dimension", isMultiValue: false, values: [{ key: "one", label: "One" }, { key: "ONE", label: "ONE" }] });
    s.file.dimensions![0]!.values.push({ key: "c", label: "C" });
    const p = plan(s); expect(p.errors).toEqual([]);
    expect(p.warnings).toContainEqual(expect.objectContaining({ rule: "W1", path: "/dimensions/1/values/1" }));
    expect(p.changes.filter(c => c.kind === "dimensionValue").map(c => c.ref).sort()).toEqual([JSON.stringify(["machine", "c"]), JSON.stringify(["new-dimension", "one"]), JSON.stringify(["new-dimension", "ONE"])].sort());
    expect(p.counts.ADDED).toBe(4);
  });
  it("labels a version-only estimate rewrite as RECALCULATED with W3", () => {
    const s = setup(); editNode(s.base, 4, n => { n.estimate!.calculatorVersion = "260722-v1"; }); s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    editNode(s.file, 4, n => { n.estimate!.calculatorVersion = "260722-v2"; });
    const p = plan(s); expect(p.errors).toEqual([]); expect(p.plan.estimates).toHaveLength(1);
    expect(p.changes.find(c => c.ref === sid(4))!.labels).toEqual(["RE_ESTIMATED", "RECALCULATED"]);
    expect(p.warnings.map(w => w.id)).toContain(`W3:scope:${sid(4)}`);
    expect(p.calculationDifferences).toEqual([expect.objectContaining({ ref: sid(4), oldVersion: "260722-v1", newVersion: "260722-v2", before: work(s.base).estimate!.calculated, after: { expectedEffortHours: "10.000000", contingencyHours: "0.000000", commercialBufferHours: "0.000000", quotedEffortHours: "10.000000" } })]);
  });
  it.each(["pert", "direct_hours"] as const)("switches to %s without a prior-model recalculation warning", model => {
    const s = setup();
    const direct = work(s.base).estimate!;
    const pert: TransferEstimate = {
      model: "pert", calculatorVersion: PERT_VERSION,
      inputs: { confidenceLevel: "P80", lines: [{ label: "Wiring", optimisticHours: "8", mostLikelyHours: "10", pessimisticHours: "18" }] },
      phaseAllocation: { mode: "HOURS", rows: [{ phase: pid(1), value: "11" }] },
    };
    if (model === "direct_hours") {
      editNode(s.base, 4, n => { n.estimate = pert; });
      s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    }
    editNode(s.file, 4, n => { n.estimate = model === "pert" ? pert : direct; });
    const p = plan(s);
    expect(p.errors).toEqual([]);
    expect(p.warnings.map(w => w.rule)).not.toContain("W3");
    expect(p.calculationDifferences).toEqual([]);
    expect(p.changes.find(c => c.ref === sid(4))?.labels).toEqual(["RE_ESTIMATED"]);
    expect(p.plan.estimates[0]?.target?.calculator.calculatorFamily).toBe(model);
  });
  it("indexes allocation and resource pins independently for each owner", () => {
    const s = setup(); for (const id of [4, 5]) editNode(s.base, id, n => { n.resources = [{ resourceType: "SW", phase: pid(1), percent: "20" }]; }); s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    for (const id of [4, 5]) editNode(s.file, id, n => { n.title += " renamed"; n.estimate!.inputs = { directEffortHours: "15", commercialMode: "FIXED", commercialBufferRate: "0" }; delete n.estimate!.calculated; n.estimate!.phaseAllocation.rows.push({ phase: pid(2), value: "5" }); });
    const p = plan(s, {}, i => { for (const id of [5, 4]) { i.resources.push({ scopeRef: sid(id), resourceType: "SW", phase: pid(1), pin: `resource-${id}`, units: "0.2" }); i.allocations.push({ scopeRef: sid(id), target: "direct_hours/direct_effort", phase: pid(1), pin: `allocation-${id}`, basisType: "HOURS", basisValue: "10", hours: "10" }); } });
    expect(p.errors).toEqual([]);
    for (const id of [4, 5]) { expect(p.plan.scope.find(r => r.ref === sid(id))!.resourcePins).toEqual([`resource-${id}`]); expect(p.plan.estimates.find(r => r.ref === sid(id))!.allocationPins).toEqual([`allocation-${id}`, null]); }
  });
  it.each(["name", "phaseCode", "external"])("indexes phase resemblance by %s", unit => {
    const s = setup(); s.base.phases![0]!.phaseCode = "DES"; s.base.phases![0]!.externalSource = "source"; s.base.phases![0]!.externalId = "design"; s.local = structuredClone(s.base); s.file = structuredClone(s.base);
    s.file.phases!.push({ ref: "new-resembling", name: unit === "name" ? "DESIGN" : "New phase", ...(unit === "phaseCode" ? { phaseCode: "DES" } : unit === "external" ? { externalSource: "source", externalId: "design" } : {}) });
    expect(plan(s).warnings.map(w => w.id)).toContain("W8:phase:new-resembling");
  });
});

describe("re-check estimate regressions", () => {
  const direct = (hours: string, phase = pid(1), version: TransferEstimate["calculatorVersion"] = "260722-v2"): TransferEstimate => ({
    model: "direct_hours", calculatorVersion: version, inputs: { directEffortHours: hours, commercialMode: "FIXED", commercialBufferRate: "0" },
    phaseAllocation: { mode: "HOURS", rows: hours === "0" ? [] : [{ phase, value: hours }] },
    calculated: { expectedEffortHours: hours, contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: hours },
  });
  it("validates empty file rows against a matching local estimate added after an estimate-free base", () => {
    const s = setup(); editNode(s.base, 4, n => { delete n.estimate; });
    editNode(s.local, 4, n => { n.estimate = direct("20"); });
    editNode(s.file, 4, n => { n.title = "File title"; n.estimate = direct("20.00", pid(1), "260722-v1"); n.estimate.phaseAllocation.rows = []; delete n.estimate.calculated; });
    const p = plan(s, { [`C:scope:${sid(4)}:estimate`]: "LOCAL" });
    expect(p.errors).toContainEqual(expect.objectContaining({ id: `E8:scope:${sid(4)}` })); expect(p.plan.estimates).toEqual([]);
  });
  it("accepts a written change from ten hours to zero with empty allocations", () => {
    const s = setup(); editNode(s.file, 4, n => { n.estimate = direct("0"); delete n.estimate.calculated; });
    const p = plan(s); expect(p.errors).toEqual([]);
    expect(p.plan.estimates).toEqual([expect.objectContaining({ ref: sid(4), target: expect.objectContaining({ totals: expect.objectContaining({ expectedEffortHours: "0.000000" }), allocations: [] }) })]);
  });
  it.each([undefined, "0", "30"])("uses only the file's calculated effort when unused inputs match neither side: %s", effort => {
    const s = setup(); editNode(s.local, 4, n => { n.estimate = direct("20"); });
    editNode(s.file, 4, n => { n.title = "File title"; n.estimate = direct("30"); n.estimate.phaseAllocation.rows = []; if (effort === undefined) delete n.estimate.calculated; else n.estimate.calculated!.expectedEffortHours = effort; });
    const p = plan(s, { [`C:scope:${sid(4)}:estimate`]: "LOCAL" });
    expect(rules(p).includes("E8")).toBe(effort === "30"); expect(p.plan.estimates).toEqual([]);
    if (effort !== "30") expect(p.errors).toEqual([]);
  });
  it.each(["unknown-phase", "duplicate", "percent"])("keeps structural checks when unused effort cannot be determined: %s", kind => {
    const s = setup(); editNode(s.local, 4, n => { n.estimate = direct("20"); });
    editNode(s.file, 4, n => { n.estimate = direct("30"); delete n.estimate.calculated;
      if (kind === "unknown-phase") n.estimate.phaseAllocation.rows[0]!.phase = "missing-phase";
      else if (kind === "duplicate") n.estimate.phaseAllocation.rows.push({ phase: pid(1), value: "0" });
      else n.estimate.phaseAllocation = { mode: "PERCENT", rows: [{ phase: pid(1), value: "50" }] };
    });
    expect(rules(plan(s, { [`C:scope:${sid(4)}:estimate`]: "LOCAL" }))).toContain(kind === "unknown-phase" ? "E4" : "E8");
  });
  it("uses L allocations and both phase sets in synthetic W3 differences", () => {
    const s = setup(); editNode(s.base, 4, n => { n.estimate = direct("5", pid(1), "260722-v1"); });
    editNode(s.local, 4, n => { n.estimate = direct("10", pid(1), "260722-v1"); });
    editNode(s.file, 4, n => { n.estimate = direct("20", pid(2)); });
    const p = plan(s, { [`C:scope:${sid(4)}:estimate`]: "FILE" }); expect(p.errors).toEqual([]);
    expect(p.calculationDifferences).toEqual([expect.objectContaining({ ref: sid(4), before: expect.objectContaining({ expectedEffortHours: "10" }), after: expect.objectContaining({ expectedEffortHours: "20.000000" }),
      allocations: [{ phase: pid(1), beforeHours: "10.000000", afterHours: "0.000000" }, { phase: pid(2), beforeHours: "0.000000", afterHours: "20.000000" }] })]);
    expect(p.warnings.map(w => w.id)).toContain(`W3:scope:${sid(4)}`); expect(p.changes.find(c => c.ref === sid(4))!.labels).toContain("RECALCULATED");
  });
});

// N3: the refresh service passes one document as both base and local when the file's
// base sequence is current. Planning must not mutate either input in place.
describe("shared base and local document", () => {
  const deepFreeze = <T>(value: T): T => { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); for (const v of Object.values(value)) deepFreeze(v); } return value; };
  it("plans the same result from one frozen shared document as from independent copies", () => {
    const shared = refreshFixture(); editNode(shared, 4, n => { n.tags = [{ category: "FEATURE", name: "Safety" }]; });
    const file = structuredClone(shared);
    editNode(file, 4, n => { const w = n as TransferWorkPackage; w.title = "X renamed"; w.estimate!.inputs = { ...w.estimate!.inputs, directEffortHours: "20" }; w.tags = []; });
    const root = file.scope as TransferGroup; root.children = [...root.children!].reverse().filter(c => c.ref !== sid(6));
    const run = (base: ProjectTransferDocument, local: ProjectTransferDocument) => planProjectRefresh({ base, local, file: analyzeRefreshFile(file), identity: fixtureIdentity(base, local), resolutions: {} });
    const independent = run(structuredClone(shared), structuredClone(shared));
    const before = structuredClone(shared); deepFreeze(shared);
    expect(run(shared, shared)).toEqual(independent);
    expect(shared).toEqual(before);
    expect(independent.changes.length).toBeGreaterThan(0);
  });
});
