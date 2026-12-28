import { describe, expect, it } from "vitest";
import type { ProjectTransferDocument, TransferGroup, TransferWorkPackage } from "@/contracts/project-transfer";
import { analyzeRefreshFile, fixtureIdentity, pid, refreshFixture, sid } from "./fixtures";
import { planProjectRefresh } from "./plan";
import { scopeMap } from "./units";

const kinds = ["tag", "dimension value", "resource type"] as const;
type Kind = typeof kinds[number];
const work = (doc: ProjectTransferDocument) => (doc.scope!.children![0]! as TransferGroup).children![0]! as TransferWorkPackage;
function definition(doc: ProjectTransferDocument, kind: Kind) {
  return kind === "tag" ? doc.tags![0]! : kind === "dimension value" ? doc.dimensions![0]!.values[0]! : doc.resourceTypes![0]!;
}
function assign(doc: ProjectTransferDocument, kind: Kind) {
  const row = work(doc);
  if (kind === "tag") row.tags = [{ category: "FEATURE", name: "Safety" }];
  else if (kind === "dimension value") row.dimensionValues = [{ dimension: "machine", value: "a" }];
  else row.resources = [{ resourceType: "SW", phase: pid(1), percent: "20" }];
}
function setup(retired = false) {
  const base = refreshFixture();
  for (const kind of kinds) { if (retired) definition(base, kind).retired = true; }
  return { base, local: structuredClone(base), file: structuredClone(base) };
}
function plan(s: ReturnType<typeof setup>, resolutions = {}) {
  return planProjectRefresh({ ...s, file: analyzeRefreshFile(s.file), identity: fixtureIdentity(s.base, s.local), resolutions });
}

describe("refresh retired vocabulary definitions", () => {
  it.each(kinds)("rejects un-retiring a %s", kind => {
    const s = setup(true); delete definition(s.file, kind).retired;
    const result = plan(s);
    expect(result.errors).toContainEqual(expect.objectContaining({ rule: "E19", message: expect.stringContaining("must stay marked as retired") }));
    expect(result.errors[0]!.message).toContain("Retire or rename choices in Project setup, then export again.");
  });
  it.each(kinds)("rejects retiring an active %s through refresh", kind => {
    const s = setup(); definition(s.file, kind).retired = true;
    expect(plan(s).errors).toContainEqual(expect.objectContaining({ rule: "E19", message: expect.stringContaining("cannot be retired through refresh") }));
  });
  it.each(kinds)("rejects a new retired %s", kind => {
    const s = setup();
    if (kind === "tag") s.file.tags!.push({ category: "FEATURE", name: "New", retired: true });
    else if (kind === "dimension value") s.file.dimensions![0]!.values.push({ key: "new", label: "New", retired: true });
    else s.file.resourceTypes!.push({ key: "NEW", name: "New", retired: true });
    expect(plan(s).errors).toContainEqual(expect.objectContaining({ rule: "E19", message: expect.stringContaining("cannot be retired through refresh") }));
    expect(JSON.stringify(plan(s).plan.vocabulary)).not.toContain('"retired":true');
  });
  it("retains retired definitions and carry-over on an unrelated edit, without vocabulary writes", () => {
    const s = setup(true);
    for (const doc of [s.base, s.local, s.file]) for (const kind of kinds) assign(doc, kind);
    work(s.file).title = "Edited X";
    work(s.file).resources = [{ resourceType: "SW", phase: pid(2), percent: "90" }];
    const result = plan(s);
    expect(result.errors).toEqual([]);
    expect(result.plan.vocabulary).toEqual({ resourceTypes: [], departments: [], tags: [], dimensions: [] });
    const target = result.plan.scope.find(row => row.ref === sid(4))!.target.data;
    expect(target.tags).toEqual(work(s.local).tags); expect(target.dimensionValues).toEqual(work(s.local).dimensionValues);
    expect(target.resources).toEqual(work(s.file).resources);
  });
});

describe("refresh retired vocabulary associations use current local membership", () => {
  it.each(kinds)("blocks a file-added retired %s and names its item", kind => {
    const s = setup(true); assign(s.file, kind);
    expect(plan(s).errors).toContainEqual(expect.objectContaining({ rule: "E22", id: `E22:scope:${sid(4)}`, message: expect.stringContaining(`Item "X" cannot add retired ${kind}`) }));
  });
  it.each(kinds)("blocks a retired %s on a new item", kind => {
    const s = setup(true); assign(s.file, kind); work(s.file).ref = "new-item";
    expect(plan(s).errors).toContainEqual(expect.objectContaining({ rule: "E22", id: "E22:scope:new-item", message: expect.stringContaining(`Item "X" cannot add retired ${kind}`) }));
  });
  it("checks L after a FILE resolution restores a resource removed locally since S", () => {
    const s = setup(true); assign(s.base, "resource type"); assign(s.file, "resource type");
    work(s.file).resources![0]!.percent = "50";
    const conflict = `C:scope:${sid(4)}:resource:SW|${pid(1)}`;
    const result = plan(s, { [conflict]: "FILE" });
    expect(result.conflicts.some(c => c.id === conflict)).toBe(true);
    expect(result.errors).toContainEqual(expect.objectContaining({ rule: "E22", message: expect.stringContaining('Item "X" cannot add retired resource type') }));
    expect(plan(s, { [conflict]: "LOCAL" }).errors).toEqual([]);
    expect(scopeMap(s.base).get(sid(4))!.data.resources).toHaveLength(1);
  });
});
