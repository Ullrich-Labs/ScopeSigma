import { describe, expect, it } from "vitest";
import { transferReasonCodes, type TransferGroup, type TransferWorkPackage } from "@/contracts/project-transfer";
import { changeReasonCodes } from "@/db/schema";
import { analyzeProjectTransfer } from "./analyze";
import { transferFixture, transferWorkPackage } from "./fixtures";
const analyze = (doc = transferFixture(), existingCodes: string[] = []) => analyzeProjectTransfer(JSON.stringify(doc), "test-sha", { existingCodes });
const wp = (doc: ReturnType<typeof transferFixture>) => doc.scope!.children![0] as TransferWorkPackage;

describe("project-transfer rules", () => {
  it("has exactly the supported change reason codes", () => expect([...transferReasonCodes].sort()).toEqual(changeReasonCodes.filter(c => c !== "LEGACY_IMPORT").sort()));
  it("accepts a complete current file and resolves every association", () => {
    const doc = transferFixture(); wp(doc).tags = doc.tags; wp(doc).dimensionValues = [{ dimension: "machine", value: "a" }]; wp(doc).resources = [{ resourceType: "PLC", phase: "design", percent: "125" }];
    const a = analyze(doc); expect(a.errors).toEqual([]); expect(a.warnings).toEqual([]); expect(a.plan!.items[1]!.resources[0]!.assignmentUnits).toBe("1.2500"); expect(a.plan!.items[1]!.tags).toEqual([0]);
  });

  it("D-119 rejects blank type unknown size as E10 on the estimate entry", () => {
    const doc = transferFixture(); wp(doc).estimate = { model: "legacy_psp", inputs: { workPackageType: " ", sizeOrDirectHours: "Q", commercialMode: "EFFORT_DRIVEN" }, phaseAllocation: { mode: "HOURS", rows: [] } };
    const result = analyze(doc);
    expect(result.errors).toContainEqual(expect.objectContaining({ rule: "E10", id: "E10:scope:work", path: expect.stringContaining("sizeOrDirectHours"), message: expect.stringContaining("“Q” is not a size") }));
    expect(result.plan).toBeNull();
  });
  const cases: [string, (doc: ReturnType<typeof transferFixture>) => void][] = [
    ["E1", d => { d.formatVersion = "bad" as "1.8"; }],
    ["E3", d => { d.phases!.push({ ...d.phases![0]! }); }],
    ["E3", d => { d.scope!.children!.push(transferWorkPackage()); }],
    ["E4", d => { wp(d).resources = [{ resourceType: "plc" }]; }],
    ["E4", d => { wp(d).tags = [{ category: "FEATURE", name: "safety" }]; }],
    ["E4", d => { wp(d).dimensionValues = [{ dimension: "Machine", value: "a" }]; }],
    ["E4", d => { wp(d).estimate!.phaseAllocation.rows[0]!.phase = "missing"; }],
    ["E5", d => { d.resourceTypes!.push({ key: "PLC", name: "Other" }); }],
    ["E5", d => { d.tags!.push({ category: "FEATURE", name: "SAFETY" }); }],
    ["E5", d => { d.dimensions!.push({ ...d.dimensions![0]!, name: "Other" }); }],
    ["E5", d => { d.dimensions![0]!.values.push({ key: "a", label: "Other" }); }],
    ["E6", d => { wp(d).tags = [d.tags![0]!, d.tags![0]!]; }],
    ["E6", d => { wp(d).dimensionValues = [{ dimension: "machine", value: "a" }, { dimension: "machine", value: "b" }]; }],
    ["E6", d => { wp(d).resources = [{ resourceType: "PLC" }, { resourceType: "PLC", phase: null }]; }],
    ["E7", d => { Object.assign(d.scope!, { estimate: wp(d).estimate }); }],
    ["E7", d => { Object.assign(wp(d), { children: [] }); }],
    ["E7", d => { d.scope = wp(d) as unknown as TransferGroup; }],
    ["E8", d => { wp(d).estimate!.phaseAllocation.rows[0]!.value = "9"; }],
    ["E8", d => { wp(d).estimate!.phaseAllocation = { mode: "PERCENT", rows: [{ phase: "design", value: "99" }] }; }],
    ["E8", d => { wp(d).estimate!.phaseAllocation.rows = [{ phase: "design", value: "5" }, { phase: "design", value: "5" }]; }],
    ["E8", d => { wp(d).estimate!.phaseAllocation.rows = []; }],
    ["E9", d => { const estimate = wp(d).estimate!; if (estimate.model === "direct_hours") estimate.inputs.commercialMode = "FIXED"; }],
    ["E9", d => { const estimate = wp(d).estimate!; if (estimate.model === "direct_hours") estimate.inputs.commercialBufferRate = "0.1"; }],
    ["E9", d => { d.phases![0]!.externalSource = "external"; }],
    ["E10", d => { wp(d).estimate = { model: "legacy_psp", inputs: { workPackageType: "unknown", sizeOrDirectHours: "M", commercialMode: "EFFORT_DRIVEN" }, phaseAllocation: wp(d).estimate!.phaseAllocation }; }],
    ["E10", d => { (wp(d).estimate!.inputs as { directEffortHours: string }).directEffortHours = "0.1234567"; }],
    ["E11", d => { d.phases![0]!.startDate = "2026-02-30"; }],
    ["E11", d => { d.phases![0]!.startDate = "0000-01-01"; }],
    ["E11", d => { Object.assign(d.phases![0]!, { startDate: "2026-02-02", finishDate: "2026-02-01" }); }],
    ["E12", d => { wp(d).resources = [{ resourceType: "PLC", phase: "design", percent: "0" }]; }],
    ["E12", d => { wp(d).resources = [{ resourceType: "PLC", percent: "20" }]; }],
    ["W1", d => { d.resourceTypes!.push({ key: "plc", name: "Other" }); }],
    ["W1", d => { d.dimensions![0]!.values.push({ key: "c", label: "Ａ" }); }],
    ["W1", d => { d.tags!.push({ category: "feature", name: "Safety" }); }],
    ["W2", d => { d.phases![0]!.children = [{ ref: "child", name: "Child" }]; }],
    ["W3", d => { wp(d).estimate!.calculatorVersion = "260722-v1"; }],
    ["W4", d => { d.scope!.outlineCode = "1"; wp(d).outlineCode = "1"; }],
    ["W5", d => { delete wp(d).estimate; }],
    ["W6", d => { Object.assign(d, { format: "scopesigma.project-intake", formatVersion: "1.0" }); }],
  ];
  it.each(cases)("reports %s for invalid or reviewable state %#", (rule, mutate) => {
    const d = transferFixture(); mutate(d); const a = analyze(d); const issues = [...a.errors, ...a.warnings];
    expect(issues.map(i => i.rule)).toContain(rule); expect(issues.every(i => i.id.startsWith(`${i.rule}:`) && i.path.startsWith("/") && i.message)).toBe(true);
  });
  it("E2 compares normalised project codes", () => { expect(analyze(undefined, ["ｉｍｐｏｒｔ-ＴＥＳＴ"]).errors.map(e => e.rule)).toContain("E2"); expect(analyze(undefined, ["another"]).errors).toEqual([]); });
  it("retains strict rejection of unknown project properties and non-object project values", () => {
    const d = transferFixture(); Object.assign(d.project, { extra: "unsupported" }); expect(analyze(d).errors.map(e => e.rule)).toContain("E1");
    for (const project of [null, [], "invalid"]) expect(analyzeProjectTransfer(JSON.stringify({ ...transferFixture(), project }), "sha", { code: "OVERRIDE", name: "Override" }).errors.map(e => e.rule)).toContain("E1");
  });
  it.each(["code", "name"] as const)("E2 applies creation rules to file and overridden %s", field => {
    for (const value of ["bad\ntext", "invisible\u200btext", "", "x".repeat(field === "code" ? 101 : 301)]) {
      const d = transferFixture(); d.project[field] = value;
      expect(analyze(d).errors).toEqual(expect.arrayContaining([expect.objectContaining({ id: `E2:/project/${field}`, path: `/project/${field}` })]));
      const clean = transferFixture();
      expect(analyzeProjectTransfer(JSON.stringify(clean), "sha", { [field]: value }).errors).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "E2", path: `/project/${field}` })]));
      expect(analyzeProjectTransfer(JSON.stringify(d), "sha", { [field]: "Repaired" }).errors).toEqual([]);
    }
  });
  it("separates phase and scope schema errors sharing ref x and preserves every path", () => {
    const d = transferFixture(); d.phases![0] = { ref: "x", name: "", phaseCode: "" }; Object.assign(wp(d), { ref: "x", title: "", description: "" });
    const errors = analyze(d).errors;
    expect(errors.map(e => e.id).sort()).toEqual(["E1:phase:x", "E1:scope:x"]);
    expect(errors.find(e => e.id === "E1:phase:x")!.paths).toEqual(["/phases/0/name", "/phases/0/phaseCode"]);
    expect(errors.find(e => e.id === "E1:scope:x")!.paths).toEqual(["/scope/children/0/title", "/scope/children/0/description"]);
    expect(errors.every(e => e.path === e.paths[0] && e.messages.length === 1)).toBe(true);
  });
  it("separates E3 duplicate phase and scope refs sharing x", () => {
    const d = transferFixture(); d.phases = [{ ref: "x", name: "First" }, { ref: "x", name: "Second" }]; d.scope!.ref = "x"; wp(d).ref = "x";
    expect(analyze(d).errors.filter(e => e.rule === "E3").map(e => e.id).sort()).toEqual(["E3:phase:x", "E3:scope:x"]);
  });
  it("E4 names unresolved resource, tag, dimension and value keys", () => {
    const d = transferFixture(); wp(d).tags = [{ category: "Missing category", name: "Missing tag" }]; wp(d).dimensionValues = [{ dimension: "machine", value: "missing-value" }, { dimension: "missing-dimension", value: "a" }]; wp(d).resources = [{ resourceType: "missing-resource" }];
    const issue = analyze(d).errors.find(e => e.rule === "E4")!;
    for (const key of ["Missing category", "Missing tag", "missing-value", "missing-dimension", "missing-resource"]) expect(issue.message).toContain(key);
    expect(issue.paths).toHaveLength(4);
  });
  it("caps returned issues and blocks a truncated warning list including late errors", () => {
    const d = transferFixture(); d.scope!.children = Array.from({ length: 600 }, (_, i) => ({ ref: `s-${i}`, type: "WORK_PACKAGE", title: "No estimate" }));
    const warningsOnly = analyze(d); expect(warningsOnly.errors.map(e => e.id)).toContain("E13:/issues"); expect(warningsOnly.truncatedIssueCount).toBe(101); expect(warningsOnly.errors.length + warningsOnly.warnings.length).toBe(500); expect(warningsOnly.plan).toBeNull();
    (d.scope!.children[599] as TransferWorkPackage).tags = [{ category: "missing", name: "missing" }];
    const lateError = analyze(d); expect(lateError.errors.length).toBeGreaterThan(0); expect(lateError.truncatedIssueCount).toBe(102); expect(lateError.plan).toBeNull();
    for (const item of d.scope!.children) item.title = "";
    const errors = analyze(d); expect(errors.errors).toHaveLength(500); expect(errors.errors.map(e => e.id)).toContain("E13:/issues"); expect(errors.plan).toBeNull();
  });
  it.each(["hours", "reason"] as const)("E10 rejects legacy override invalid %s in an import file", field => {
    const d = transferFixture(); wp(d).estimate = { model: "legacy_psp", inputs: { workPackageType: "PLC SW/HW Configuration", sizeOrDirectHours: "M", commercialMode: "EFFORT_DRIVEN", selectedEffortOverride: { hours: field === "hours" ? "not-hours" : "10", reason: field === "reason" ? "   " : "Justified override", sourceFormula: null } }, phaseAllocation: { mode: "HOURS", rows: [{ phase: "design", value: "10" }] } };
    expect(analyze(d).errors.map(e => e.rule)).toContain("E10");
  });
  it.each(["scope", "phases"] as const)("E13 rejects 100,000-level %s JSON without stack overflow", kind => {
    const node = kind === "scope" ? '{"ref":"g","type":"GROUP","title":"Group","children":[' : '{"ref":"p","name":"Phase","children":[';
    const nested = node.repeat(100_000) + (kind === "scope" ? '{"ref":"leaf","type":"GROUP","title":"Leaf"}' : '{"ref":"leaf","name":"Leaf"}') + ']}'.repeat(100_000);
    const content = '{"format":"scopesigma.project-transfer","formatVersion":"1.1","project":{"code":"DEEP","name":"Deep"},"' + kind + '":' + (kind === "phases" ? '[' + nested + ']' : nested) + '}';
    expect(new TextEncoder().encode(content).length).toBeLessThan(10 * 1024 * 1024);
    expect(analyzeProjectTransfer(content, "sha").errors[0]).toMatchObject({ rule: "E13" });
  });
  it("accepts multi-value dimensions, high percentages and zero unallocated effort", () => {
    const d = transferFixture(); d.dimensions![0]!.isMultiValue = true; wp(d).dimensionValues = [{ dimension: "machine", value: "a" }, { dimension: "machine", value: "b" }];
    wp(d).estimate = { model: "direct_hours", inputs: { directEffortHours: "0", commercialMode: "FIXED", commercialBufferRate: "0" }, phaseAllocation: { mode: "PERCENT", rows: [] } }; expect(analyze(d).errors).toEqual([]);
  });
  it("keeps ref-based ids stable across placement changes", () => { const d = transferFixture(); delete wp(d).estimate; const id = analyze(d).warnings[0]!.id; d.scope!.children!.unshift(transferWorkPackage("other")); expect(analyze(d).warnings.map(w => w.id)).toContain(id); });
  it("rejects invalid JSON, escaped and literal lone surrogates", () => {
    for (const content of ["{", '"\\ud800"', '"\ud800"']) expect(analyzeProjectTransfer(content, "sha").errors[0]!.rule).toBe("E1");
    const d = transferFixture(); d.project.name = "😀"; expect(analyze(d).errors).toEqual([]);
  });
  it.each([
    ["root", '"format":', '"format":"bad",', "format"],
    ["scope child", '"ref":"work"', '"ref":"shadow",', "ref"],
    ["estimate input", '"directEffortHours":', '"directEffortHours":"999",', "directEffortHours"],
    ["escaped-equal input", '"directEffortHours":', '"directEffort\\u0048ours":"999",', "directEffortHours"],
  ] as const)("E1 rejects duplicate members in %s before any other analysis", (_, target, inserted, key) => {
    const content = JSON.stringify(transferFixture()).replace(target, inserted + target);
    for (const options of [{}, { estimates: "none" as const, projectIdentity: "refresh" as const }]) {
      const a = analyzeProjectTransfer(content, "sha", options);
      expect(a.errors).toEqual([expect.objectContaining({ rule: "E1", path: "/", message: `Duplicate property ${JSON.stringify(key)} in an object.` })]);
      expect(a.plan).toBeNull(); expect(a.warnings).toEqual([]); expect(a.project).toBeNull();
    }
  });
  it.each(['{"":0,"":1}', '{"a" :0,\n "a"\t\r\n: 1}', '{"__proto__":0,"__proto__":1}', '{"a\\\"b":0,"a\\u0022b":1}', '{"a\\\\b":0,"a\\u005cb":1}', '{"😀":0,"\\ud83d\\ude00":1}'])("E1 compares decoded property names in %s", content => {
    expect(analyzeProjectTransfer(content, "sha").errors[0]).toMatchObject({ rule: "E1", message: expect.stringContaining("Duplicate property") });
  });
  it("allows the same member names in sibling objects and ignores JSON punctuation inside values", () => {
    const d = transferFixture(); d.scope!.children!.push(transferWorkPackage("other")); wp(d).title = 'Escaped "quote", backslash \\, and {"a":1,"a":2}';
    expect(analyze(d).errors).toEqual([]);
  });
  it("E13 refuses over-depth documents with duplicate members at 100,000 levels without recursion", () => {
    const content = '{"nested":'.repeat(100_000) + '{"key":0,"key":1}' + '}'.repeat(100_000);
    expect(analyzeProjectTransfer(content, "sha").errors[0]).toMatchObject({ rule: "E13", id: "E13:/budget" });
  });
  it("does not repair inconsistent source HOURS with W3", () => { const d = transferFixture(); wp(d).estimate!.calculatorVersion = "old"; wp(d).estimate!.calculated = { expectedEffortHours: "4", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "4" }; expect(analyze(d).errors.map(e => e.rule)).toContain("E8"); });
  it("redistributes W3 and preserves exact old/new phase totals", () => {
    const d = transferFixture(); const e = wp(d).estimate!; e.calculated = { expectedEffortHours: "3", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "3" }; e.phaseAllocation.rows = [{ phase: "design", value: "1" }, { phase: "test", value: "2" }];
    const a = analyze(d); expect(a.errors).toEqual([]); expect(a.warnings.map(w => w.id)).toEqual(["W3:scope:work"]); expect(a.hoursPerPhase.map(p => [p.beforeHours, p.afterHours])).toEqual([["1.000000", "3.333333"], ["2.000000", "6.666667"]]);
  });
  it("converts PERCENT at microhour precision with earlier-row ties", () => {
    const d = transferFixture(); const e = wp(d).estimate!; (e.inputs as { directEffortHours: string }).directEffortHours = "0.000001";
    e.phaseAllocation = { mode: "PERCENT", rows: [{ phase: "design", value: "50" }, { phase: "test", value: "50" }] };
    const a = analyze(d); expect(a.errors).toEqual([]); expect(a.plan!.items[1]!.estimate!.allocations.map(r => r.hours)).toEqual(["0.000001", "0.000000"]);
  });
  it("blocks zero-weight W3 and allows redistribution down to zero", () => {
    const d = transferFixture(), e = wp(d).estimate!; e.calculatorVersion = "old"; e.phaseAllocation.rows[0]!.value = "0"; expect(analyze(d).errors.map(e => e.rule)).toContain("E8");
    e.phaseAllocation.rows[0]!.value = "10"; (e.inputs as { directEffortHours: string }).directEffortHours = "0"; expect(analyze(d).plan!.items[1]!.estimate!.allocations[0]!.hours).toBe("0.000000");
  });
  it("classifies legacy FIXED zero effort as E10", () => {
    const d = transferFixture(); wp(d).estimate = { model: "legacy_psp", inputs: { workPackageType: "", sizeOrDirectHours: "0", commercialMode: "FIXED", commercialBufferRate: "0" }, phaseAllocation: { mode: "HOURS", rows: [] } };
    expect(analyze(d).errors.map(e => e.rule)).toContain("E10");
  });
  it("accepts matching current results and compares every total numerically", () => {
    const d = transferFixture(), e = wp(d).estimate!; e.calculatorVersion = "260722-v2"; e.calculated = { expectedEffortHours: "10.000000", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "10" };
    expect(analyze(d).warnings).toEqual([]);
    for (const key of ["expectedEffortHours", "contingencyHours", "commercialBufferHours", "quotedEffortHours"] as const) { const copy = structuredClone(d); (wp(copy).estimate!.calculated!)[key] = "11"; expect(analyze(copy).warnings.map(w => w.id)).toContain("W3:scope:work"); }
  });
  it("uses refs for object-level schema errors", () => { const d = transferFixture(); d.phases![0]!.externalSource = "source"; expect(analyze(d).errors.map(e => e.id)).toContain("E9:phase:design"); });
  it("E13 enforces file bytes, 5,000 items and 1,000 phases", () => {
    const d = transferFixture(); d.scope!.children = Array.from({ length: 4999 }, (_, i) => transferWorkPackage(`s-${i}`)); expect(analyze(d).errors).toEqual([]); d.scope!.children.push(transferWorkPackage("overflow")); expect(analyze(d).errors[0]!.rule).toBe("E13");
    d.scope!.children = []; d.phases = Array.from({ length: 1000 }, (_, i) => ({ ref: `p-${i}`, name: "Phase" })); expect(analyze(d).errors).toEqual([]); d.phases.push({ ref: "overflow", name: "Phase" }); expect(analyze(d).errors[0]!.rule).toBe("E13");
    const tiny = JSON.stringify(transferFixture());
    expect(analyzeProjectTransfer(tiny + " ".repeat(10 * 1024 * 1024 - tiny.length), "sha").errors).toEqual([]);
    expect(analyzeProjectTransfer(" ".repeat(10 * 1024 * 1024 + 1), "sha").errors[0]!.id).toBe("E13:/");
  });
  it.each(["scope", "phases"] as const)("E13 handles %s depth before recursive parsing", kind => {
    const d = transferFixture();
    if (kind === "scope") { let group = d.scope!; group.children = []; for (let i = 1; i < 64; i++) { const next: TransferGroup = { ref: `s-${i}`, title: "Group", type: "GROUP", children: [] }; group.children = [next]; group = next; } expect(analyze(d).errors).toEqual([]); group.children = [{ ref: "overflow", title: "Group", type: "GROUP" }]; }
    else { let phase = d.phases![0]!; for (let i = 1; i < 64; i++) { const next = { ref: `p-${i}`, name: "Phase" }; phase.children = [next]; phase = next; } expect(analyze(d).errors).toEqual([]); phase.children = [{ ref: "overflow", name: "Phase" }]; }
    expect(analyze(d).errors[0]!.rule).toBe("E13");
  });
});
