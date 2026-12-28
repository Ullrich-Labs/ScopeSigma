import { describe, expect, it } from "vitest";
import { projectTransferExportWarnings } from "@/application/project-transfer-limits";
import { canonicalExportDecimal, exportResourcePercent, mapProjectExport, ProjectExportError, type ProjectExportSnapshot } from "@/application/project-export-mapping";
import { PROJECT_TRANSFER_LIMITS, projectTransferDocumentSchema, type TransferWorkPackage } from "@/contracts/project-transfer";

const id = (n: number) => `019d835e-1000-7000-8000-${String(n).padStart(12, "0")}`;
const metadata = { exportedAt: "2026-10-31T12:00:00.000Z", applicationRevision: "9f624c9" };
function fixture(): ProjectExportSnapshot {
  const item = (n: number, sortOrder: number, parent: number | null, nodeType: "GROUP" | "WORK_PACKAGE" = "WORK_PACKAGE") => ({
    scopeItemId: id(n), revisionId: id(n + 100), revisionNumber: 1, projectSequence: 3, nodeType,
    parentScopeItemId: parent === null ? null : id(parent), sortOrder, outlineCode: null, title: `Item ${n}`,
    description: null, actualEffortHours: null, completionPercent: null, contractType: null, departmentId: null, billingPackageId: null, statusCode: null, lifecycleState: "ACTIVE" as const, retiredReason: null, tagIds: [], dimensionValues: [],
  });
  return {
    project: { code: "EXAMPLE", name: "Synthetic project", changeSequence: 3 },
    scope: [item(3, 1, 1), item(1, 0, null, "GROUP"), item(2, 0, 1)],
    phases: [5, 4].map(n => ({ phaseId: id(n), parentPhaseId: n === 5 ? id(4) : null, sortOrder: 0, name: `Phase ${n}`,
      phaseCode: "", externalSource: null, externalId: null, startDate: null, finishDate: null,
      workingDurationMinutes: "12.500000", endsWithMilestone: false, milestoneLabel: null, calendarName: null, notes: "First line\nSecond line" })),
    resourceTypes: [{ id: id(6), key: "PLC", name: "PLC engineer" }], tags: [],
    dimensions: [{ id: id(7), key: "empty", name: "Empty", isMultiValue: true }], dimensionValues: [],
    resources: [{ scopeItemRevisionId: id(102), resourceTypeId: id(6), phaseId: id(4), assignmentUnits: "0.1250" },
      { scopeItemRevisionId: id(103), resourceTypeId: id(6), phaseId: null, assignmentUnits: null }],
    estimates: [{ id: id(8), scopeItemId: id(2), model: "legacy_psp", calculatorVersion: "260722-v1", inputs: {
      workPackageType: "", sizeOrDirectHours: "1.0000000001", novelty: "0.123456789", integration: "", riskImpact: null,
      commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null,
      selectedEffortOverride: { hours: "12.50000000", reason: "Approved\nallowance", sourceFormula: "=SUM(A1:A2)" },
    }, expectedEffortHours: "12.500000", contingencyHours: "0.000000", commercialBufferHours: "0.000000", quotedEffortHours: "12.500000" }],
    allocations: [{ estimateRevisionId: id(8), phaseId: id(5), resolvedHours: "10.000000" }, { estimateRevisionId: id(8), phaseId: id(4), resolvedHours: "2.500000" }],
  };
}
const workPackage = (document: ReturnType<typeof mapProjectExport>, n = 0) => document.scope!.children![n] as TransferWorkPackage;

describe("pure project export mapping", () => {
  it.each([["12.500000", "12.5"], ["0.000000", "0"], ["999999999999.123456", "999999999999.123456"], ["00012.000010", "12.00001"]])("canonicalizes storage decimal %s exactly", (value, expected) => {
    expect(canonicalExportDecimal(value, "item", "field")).toBe(expected);
  });
  it.each([["0.2000", "20"], ["0.1250", "12.5"], ["0.0001", "0.01"], ["2.0000", "200"]])("converts FTE %s exactly", (value, expected) => expect(exportResourcePercent(value, "item")).toBe(expected));
  it.each(["0.00001", "0", "-0.2", "100000.0000"])("rejects an unrepresentable resource percent %s", value => expect(() => exportResourcePercent(value, "Item 2")).toThrow(ProjectExportError));
  it("preserves text, legacy precision and override provenance, orders trees and allocations, omits empty optionals", () => {
    const document = mapProjectExport(fixture(), metadata);
    expect(projectTransferDocumentSchema.safeParse(document).success).toBe(true);
    expect(Object.keys(document)).toEqual(["format", "formatVersion", "source", "project", "resourceTypes", "dimensions", "phases", "scope"]);
    expect(Object.keys(document.scope!)).toEqual(["ref", "title", "type", "children"]);
    expect(document.scope!.children!.map(row => row.ref)).toEqual([`s-${id(2)}`, `s-${id(3)}`]);
    expect(document.phases![0]).toEqual({ ref: `p-${id(4)}`, name: "Phase 4", workingDurationMinutes: "12.5", notes: "First line\nSecond line",
      children: [{ ref: `p-${id(5)}`, name: "Phase 5", workingDurationMinutes: "12.5", notes: "First line\nSecond line" }] });
    expect(document.dimensions![0]!.values).toEqual([]);
    const wp = workPackage(document);
    expect(wp.estimate!.inputs).toEqual({ workPackageType: "", sizeOrDirectHours: "1.0000000001", novelty: "0.123456789", commercialMode: "EFFORT_DRIVEN",
      selectedEffortOverride: { hours: "12.50000000", reason: "Approved\nallowance", sourceFormula: "=SUM(A1:A2)" } });
    expect(Object.keys(wp.estimate!)).toEqual(["model", "inputs", "calculatorVersion", "phaseAllocation", "calculated"]);
    expect(wp.estimate!.calculatorVersion).toBe("260722-v1");
    expect(wp.estimate!.phaseAllocation).toEqual({ mode: "HOURS", rows: [{ phase: `p-${id(5)}`, value: "10" }, { phase: `p-${id(4)}`, value: "2.5" }] }); // stored sort order, not phase tree order
    expect(wp.resources).toEqual([{ resourceType: "PLC", phase: `p-${id(4)}`, percent: "12.5" }]);
    expect(workPackage(document, 1).resources).toEqual([{ resourceType: "PLC" }]);
    expect(wp.actualEffortHours).toBeNull();
  });
  it("ADR-090 exports actual effort as a canonical decimal", () => {
    const snapshot = fixture(); snapshot.scope[0] = { ...snapshot.scope[0]!, actualEffortHours: "12.500000" };
    const document = mapProjectExport(snapshot, metadata);
    const all = JSON.stringify(document);
    expect(all).toContain('"actualEffortHours":"12.5"'); expect(all).not.toContain("12.500000\"");
  });
  it("ADR-104 exports completion as a canonical decimal and null when not recorded", () => {
    const snapshot = fixture();
    expect(workPackage(mapProjectExport(snapshot, metadata)).completionPercent).toBeNull();
    snapshot.scope[0] = { ...snapshot.scope[0]!, completionPercent: "40.50" };
    const all = JSON.stringify(mapProjectExport(snapshot, metadata));
    expect(all).toContain('"completionPercent":"40.5"'); expect(all).not.toContain('"40.50"');
  });
  it("supplies null for a v1 override with no stored sourceFormula", () => {
    const snapshot = fixture();
    snapshot.estimates[0]!.inputs.selectedEffortOverride = { hours: "3.125", reason: "Historic approval" };
    expect(workPackage(mapProjectExport(snapshot, metadata)).estimate!.inputs).toMatchObject({
      selectedEffortOverride: { hours: "3.125", reason: "Historic approval", sourceFormula: null },
    });
  });
  it("preserves padded v1 override hours and unbounded legacy type, size and reason", () => {
    const snapshot = fixture(), workPackageType = " Historic type ".repeat(30), sizeOrDirectHours = "3".repeat(150), reason = " Approval ".repeat(80);
    Object.assign(snapshot.estimates[0]!.inputs, { workPackageType, sizeOrDirectHours,
      selectedEffortOverride: { hours: " 3.125 ", reason, sourceFormula: null } });
    expect(workPackage(mapProjectExport(snapshot, metadata)).estimate!.inputs).toMatchObject({ workPackageType, sizeOrDirectHours,
      selectedEffortOverride: { hours: " 3.125 ", reason, sourceFormula: null } });
  });
  it("retains resource and allocation snapshot order when associations are interleaved", () => {
    const snapshot = fixture(); snapshot.resourceTypes.push({ id: id(9), key: "SW", name: "Software" });
    snapshot.resources.unshift({ scopeItemRevisionId: id(102), resourceTypeId: id(9), phaseId: null, assignmentUnits: null });
    snapshot.allocations.splice(1, 0, { estimateRevisionId: id(999), phaseId: id(4), resolvedHours: "99" });
    const wp = workPackage(mapProjectExport(snapshot, metadata));
    expect(wp.resources).toEqual([{ resourceType: "SW" }, { resourceType: "PLC", phase: `p-${id(4)}`, percent: "12.5" }]);
    expect(wp.estimate!.phaseAllocation.rows).toEqual([{ phase: `p-${id(5)}`, value: "10" }, { phase: `p-${id(4)}`, value: "2.5" }]);
  });
  it("preserves direct formula provenance and required empty allocation rows for zero effort", () => {
    const snapshot = fixture();
    Object.assign(snapshot.estimates[0]!, { model: "direct_hours", calculatorVersion: "260722-v2", inputs: { directEffortHours: "0.000000", commercialMode: "EFFORT_DRIVEN", sourceKind: "DIRECT_FORMULA", sourceFormula: "=A1*0" }, expectedEffortHours: "0.000000", quotedEffortHours: "0.000000" });
    snapshot.allocations = [];
    const estimate = workPackage(mapProjectExport(snapshot, metadata)).estimate!;
    expect(estimate.inputs).toEqual({ directEffortHours: "0.000000", commercialMode: "EFFORT_DRIVEN", sourceKind: "DIRECT_FORMULA", sourceFormula: "=A1*0" });
    expect(estimate.phaseAllocation.rows).toEqual([]);
    expect(estimate.calculated!.expectedEffortHours).toBe("0");
  });
  it("preserves vocabulary order and maps selected tags and multi-value dimensions in that order", () => {
    const snapshot = fixture();
    snapshot.tags = [{ id: id(10), category: "B", name: "Second" }, { id: id(9), category: "A", name: "First" }];
    snapshot.dimensionValues = [{ id: id(12), dimensionId: id(7), key: "b", label: "B\nline" }, { id: id(11), dimensionId: id(7), key: "a", label: "A" }];
    snapshot.scope[2]!.tagIds = [id(9), id(10)];
    snapshot.scope[2]!.dimensionValues = [11, 12].map(n => ({ dimensionId: id(7), dimensionKey: "empty", valueId: id(n), valueKey: n === 11 ? "a" : "b" }));
    snapshot.dimensions.push({ id: id(20), key: "later", name: "Later", isMultiValue: true });
    snapshot.dimensionValues.unshift({ id: id(21), dimensionId: id(20), key: "first-in-snapshot", label: "Later dimension" });
    snapshot.scope[2]!.dimensionValues.unshift({ dimensionId: id(20), dimensionKey: "later", valueId: id(21), valueKey: "first-in-snapshot" });
    const doc = mapProjectExport(snapshot, metadata);
    expect(doc.tags).toEqual(snapshot.tags.map(({ category, name }) => ({ category, name })));
    expect(workPackage(doc).tags).toEqual(doc.tags);
    expect(workPackage(doc).dimensionValues).toEqual([{ dimension: "empty", value: "b" }, { dimension: "empty", value: "a" }, { dimension: "later", value: "first-in-snapshot" }]);
    expect(doc.dimensions![0]!.values.map(value => value.label)).toEqual(["B\nline", "A"]);
  });
  it("excludes retired items, omits empty scope and vocabulary and unknown revision metadata", () => {
    const snapshot = fixture();
    snapshot.scope[0]!.lifecycleState = "RETIRED";
    expect(mapProjectExport(snapshot, metadata).scope!.children).toHaveLength(1);
    snapshot.scope = []; snapshot.phases = []; snapshot.dimensions = []; snapshot.resourceTypes = []; snapshot.estimates = [];
    const doc = mapProjectExport(snapshot, { exportedAt: metadata.exportedAt });
    expect(Object.keys(doc)).toEqual(["format", "formatVersion", "source", "project"]);
    expect(doc.source).not.toHaveProperty("applicationRevision");
  });
  it("handles an empty root and lowercase refs", () => {
    const snapshot = fixture(); snapshot.scope = [snapshot.scope[1]!]; snapshot.scope[0]!.scopeItemId = "019D835E-ABCD-7000-8000-000000000001";
    expect(mapProjectExport(snapshot, metadata).scope).toEqual({ ref: "s-019d835e-abcd-7000-8000-000000000001", title: "Item 1", type: "GROUP" });
  });
  it.each(["multiple roots", "work package root", "orphan", "cycle"])("rejects invalid scope: %s", kind => {
    const snapshot = fixture();
    if (kind === "multiple roots") snapshot.scope[0]!.parentScopeItemId = null;
    if (kind === "work package root") snapshot.scope[1]!.nodeType = "WORK_PACKAGE";
    if (kind === "orphan") snapshot.scope[0]!.parentScopeItemId = id(99);
    if (kind === "cycle") snapshot.scope[0]!.parentScopeItemId = snapshot.scope[0]!.scopeItemId;
    expect(() => mapProjectExport(snapshot, metadata)).toThrow(ProjectExportError);
  });
  it.each(["title", "input", "total", "phase", "model"])("reports the item and field for unrepresentable %s without coercion", kind => {
    const snapshot = fixture();
    if (kind === "title") snapshot.scope[2]!.title = " padded ";
    if (kind === "input") snapshot.estimates[0]!.inputs.novelty = " 0.2 ";
    if (kind === "total") snapshot.estimates[0]!.expectedEffortHours = "1.1234567";
    if (kind === "phase") snapshot.phases[0]!.name = " padded ";
    if (kind === "model") snapshot.estimates[0]!.model = "unknown";
    expect(() => mapProjectExport(snapshot, metadata)).toThrow(ProjectExportError);
    try { mapProjectExport(snapshot, metadata); } catch (error) {
      expect(error).toMatchObject({ httpStatus: 422, details: { item: expect.any(String), field: expect.any(String) } });
      expect((error as Error).message).toMatch(/Cannot export/);
    }
  });
  it("names a phase when an object-level pairing refinement fails", () => {
    const snapshot = fixture(); snapshot.phases[0]!.externalSource = "legacy";
    expect(() => mapProjectExport(snapshot, metadata)).toThrow(`Cannot export Phase 5 (p-${id(5)}): phases.0.children.0`);
  });
  it("maps 3000 populated work packages with their own vocabulary, resources and allocations", () => {
    const snapshot = fixture(), root = snapshot.scope[1]!, leaf = snapshot.scope[2]!, template = snapshot.estimates[0]!;
    snapshot.scope = [root]; snapshot.tags = []; snapshot.dimensionValues = []; snapshot.resources = []; snapshot.allocations = []; snapshot.estimates = [];
    for (let index = 0; index < 3000; index++) {
      const scopeItemId = id(index + 1000), revisionId = id(index + 5000), estimateId = id(index + 9000), tagId = id(index + 13000), valueId = id(index + 17000);
      snapshot.scope.push({ ...leaf, scopeItemId, revisionId, sortOrder: index, tagIds: [tagId],
        dimensionValues: [{ dimensionId: id(7), dimensionKey: "empty", valueId, valueKey: `value-${index}` }] });
      snapshot.tags.push({ id: tagId, category: "FEATURE", name: `Tag ${index}` });
      snapshot.dimensionValues.push({ id: valueId, dimensionId: id(7), key: `value-${index}`, label: `Value ${index}` });
      snapshot.resources.push({ scopeItemRevisionId: revisionId, resourceTypeId: id(6), phaseId: id(4), assignmentUnits: "0.2" });
      snapshot.estimates.push({ ...template, id: estimateId, scopeItemId, model: "direct_hours", calculatorVersion: "260722-v2",
        inputs: { directEffortHours: "1", commercialMode: "EFFORT_DRIVEN" }, expectedEffortHours: "1", quotedEffortHours: "1" });
      snapshot.allocations.push({ estimateRevisionId: estimateId, phaseId: id(4), resolvedHours: "1" });
    }
    const document = mapProjectExport(snapshot, metadata);
    expect(document.scope!.children).toHaveLength(3000);
    for (const [index, item] of document.scope!.children!.entries()) {
      expect(item.tags).toEqual([{ category: "FEATURE", name: `Tag ${index}` }]);
      expect(item.dimensionValues).toEqual([{ dimension: "empty", value: `value-${index}` }]);
      const wp = item as TransferWorkPackage;
      expect(wp.resources).toEqual([{ resourceType: "PLC", phase: `p-${id(4)}`, percent: "20" }]);
      expect(wp.estimate!.phaseAllocation.rows).toEqual([{ phase: `p-${id(4)}`, value: "1" }]);
    }
  });
  function chain(kind: "scope" | "phase", depth: number): ProjectExportSnapshot {
    const snapshot = fixture(), root = snapshot.scope[1]!, phase = snapshot.phases[0]!;
    snapshot.scope = []; snapshot.phases = []; snapshot.resources = []; snapshot.estimates = []; snapshot.allocations = [];
    for (let index = 0; index < depth; index++) {
      if (kind === "scope") snapshot.scope.push({ ...root, scopeItemId: id(index + 1000), revisionId: id(index + 5000), parentScopeItemId: index ? id(index + 999) : null });
      else snapshot.phases.push({ ...phase, phaseId: id(index + 1000), parentPhaseId: index ? id(index + 999) : null });
    }
    return snapshot;
  }
  it.each(["scope", "phase"] as const)("rejects a 3000-level %s chain with a typed 422 before recursion", kind => {
    try { mapProjectExport(chain(kind, 3000), metadata); expect.fail("Expected a depth error"); }
    catch (error) {
      expect(error).toBeInstanceOf(ProjectExportError);
      expect(error).not.toBeInstanceOf(RangeError);
      expect(error).toMatchObject({ httpStatus: 422, message: expect.stringContaining("Nesting depth exceeds what the transfer format can carry") });
    }
  });
  it.each(["scope", "phase"] as const)("exports a %s chain just over the import depth limit with a size warning", kind => {
    const document = mapProjectExport(chain(kind, PROJECT_TRANSFER_LIMITS.maxDepth + 1), metadata);
    expect(projectTransferExportWarnings(document)).toEqual(["SIZE_LIMIT_EXCEEDED"]);
  });
  it.each(["scope", "phase"] as const)("maps, Zod-parses and JSON-stringifies a %s chain at the 256-level safety boundary", kind => {
    const document = mapProjectExport(chain(kind, 256), metadata);
    const json = JSON.stringify(projectTransferDocumentSchema.parse(document), null, 2) + "\n";
    expect(JSON.parse(json)).toEqual(document);
    expect(projectTransferExportWarnings(document)).toEqual(["SIZE_LIMIT_EXCEEDED"]);
    expect(() => mapProjectExport(chain(kind, 257), metadata)).toThrow(ProjectExportError);
  });
  it("is deterministic and does not mutate the plain snapshot", () => {
    const snapshot = fixture(), before = structuredClone(snapshot);
    expect(JSON.stringify(mapProjectExport(snapshot, metadata))).toBe(JSON.stringify(mapProjectExport(snapshot, metadata)));
    expect(snapshot).toEqual(before);
  });
});
