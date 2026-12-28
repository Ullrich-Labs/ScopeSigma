import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { generateProjectTransferSchema } from "../../scripts/dev/generate-project-transfer-schema";
import { projectTransferDocumentSchema, parseProjectTransferDocument } from "@/contracts/project-transfer";

const directory = new URL("../../docs/templates/ai-project-intake/", import.meta.url);
describe("published project transfer format", () => {
  it("keeps the generated schema current, deterministic and recursively referenced", async () => {
    const committed = await readFile(new URL("scopesigma-project-transfer.schema.json", directory), "utf8");
    expect(committed).toBe(generateProjectTransferSchema());
    expect(generateProjectTransferSchema()).toBe(committed);
    const schema = JSON.parse(committed);
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(Object.keys(schema.$defs).sort()).toEqual(["phase", "rootGroup", "scopeItem"]);
    // No JSON Schema validator dependency is installed. Check every local $ref resolves,
    // then use the authoritative Zod parser on both examples below.
    const refs = [...committed.matchAll(/"\$ref": "#\/\$defs\/([^"]+)"/g)].map(match => match[1]!);
    expect(refs.length).toBeGreaterThan(2);
    for (const ref of refs) expect(schema.$defs).toHaveProperty(ref);
    expect(schema.properties.format.const).toBe("scopesigma.project-transfer");
    expect(schema.properties.formatVersion.const).toBe("1.8");
  });
  it.each(["example-project-intake-1.0.json", "example-project-transfer.json"])("parses %s with the authoritative contract", async filename => {
    const result = parseProjectTransferDocument(JSON.parse(await readFile(new URL(filename, directory), "utf8")));
    expect(result.success).toBe(true);
    if (result.success) expect(result.document.formatVersion).toBe("1.8");
  });
});

describe("retired vocabulary definitions", () => {
  it("accepts only true on definitions and rejects it on references and old intake", () => {
    const base = { format: "scopesigma.project-transfer", formatVersion: "1.8", project: { code: "T", name: "Transfer" }, tags: [{ category: "FEATURE", name: "Old", retired: true }], resourceTypes: [{ key: "sw", name: "Software", retired: true }], dimensions: [{ key: "machine", name: "Machine", isMultiValue: false, values: [{ key: "a", label: "A", retired: true }] }] };
    expect(projectTransferDocumentSchema.safeParse(base).success).toBe(true);
    expect(projectTransferDocumentSchema.safeParse({ ...base, tags: [{ category: "FEATURE", name: "Old", retired: false }] }).success).toBe(false);
    expect(projectTransferDocumentSchema.safeParse({ ...base, scope: { type: "GROUP", ref: "root", title: "Root", tags: base.tags } }).success).toBe(false);
    expect(parseProjectTransferDocument({ ...base, format: "scopesigma.project-intake", formatVersion: "1.0", changeSet: { reasonCode: "OTHER", internalReason: "Import" }, scope: { type: "GROUP", ref: "root", title: "Root" } }).success).toBe(false);
  });
});

describe("ADR-090 actual effort and format versions", () => {
  const doc = (formatVersion: string, wp: Record<string, unknown>) => ({ format: "scopesigma.project-transfer", formatVersion, project: { code: "T", name: "Transfer" },
    scope: { type: "GROUP", ref: "root", title: "Root", children: [{ type: "WORK_PACKAGE", ref: "wp", title: "Leaf", ...wp }] } });
  it("reads actualEffortHours only from 1.2 files and still reads 1.1 files without it", () => {
    expect(parseProjectTransferDocument(doc("1.2", { actualEffortHours: "12.5" }))).toMatchObject({ success: true, sourceFormatVersion: "1.2" });
    expect(parseProjectTransferDocument(doc("1.1", {}))).toMatchObject({ success: true, sourceFormatVersion: "1.1" });
    const refused = parseProjectTransferDocument(doc("1.1", { actualEffortHours: "12.5" }));
    expect(refused.success).toBe(false);
    if (!refused.success) expect(refused.issues[0]!.path).toEqual(["scope", "children", 0, "actualEffortHours"]);
    expect(parseProjectTransferDocument(doc("1.2", { actualEffortHours: "1,5" })).success).toBe(false);
    expect(parseProjectTransferDocument({ ...doc("1.0", { actualEffortHours: "1" }), format: "scopesigma.project-intake", changeSet: { reasonCode: "OTHER", internalReason: "Import" } }).success).toBe(false);
    expect(parseProjectTransferDocument({ ...doc("1.0", {}), format: "scopesigma.project-intake", changeSet: { reasonCode: "OTHER", internalReason: "Import" } }).success).toBe(true);
  });
});

describe("ADR-104 completion and format versions", () => {
  const doc = (formatVersion: string, wp: Record<string, unknown>) => ({ format: "scopesigma.project-transfer", formatVersion, project: { code: "T", name: "Transfer" },
    scope: { type: "GROUP", ref: "root", title: "Root", children: [{ type: "WORK_PACKAGE", ref: "wp", title: "Leaf", ...wp }] } });
  it("reads completionPercent only from 1.4 files and still reads 1.3 files without it", () => {
    expect(parseProjectTransferDocument(doc("1.4", { completionPercent: "40.5" }))).toMatchObject({ success: true, sourceFormatVersion: "1.4",
      document: { scope: { children: [{ completionPercent: "40.5" }] } } });
    expect(parseProjectTransferDocument(doc("1.4", { completionPercent: null }))).toMatchObject({ success: true });
    expect(parseProjectTransferDocument(doc("1.3", { actualEffortHours: "2" }))).toMatchObject({ success: true, sourceFormatVersion: "1.3",
      document: { scope: { children: [expect.not.objectContaining({ completionPercent: expect.anything() })] } } });
    for (const version of ["1.1", "1.2", "1.3"]) {
      const refused = parseProjectTransferDocument(doc(version, { completionPercent: "40" }));
      expect(refused).toMatchObject({ success: false, issues: [{ path: ["scope", "children", 0, "completionPercent"], message: "completionPercent needs formatVersion 1.4." }] });
    }
  });
  it.each(["100.5", "101", "-1", "+5", "1,5", "40.125", "1e1", ""])("rejects completion %s", value => {
    expect(parseProjectTransferDocument(doc("1.4", { completionPercent: value })).success).toBe(false);
  });
  it("rejects completion on a group", () => {
    expect(parseProjectTransferDocument({ ...doc("1.4", {}), scope: { type: "GROUP", ref: "root", title: "Root", completionPercent: "0" } }).success).toBe(false);
  });
});

describe("work-package contract type", () => {
  const doc = (formatVersion: string, fields: Record<string, unknown>) => ({
    format: "scopesigma.project-transfer", formatVersion, project: { code: "T", name: "Transfer" },
    scope: { type: "GROUP", ref: "root", title: "Root", children: [{ type: "WORK_PACKAGE", ref: "wp", title: "Leaf", ...fields }] },
  });
  it("reads the contract choice in 1.7 and keeps older packages unset", () => {
    expect(parseProjectTransferDocument(doc("1.7", { contractType: "FIXED_PRICE" }))).toMatchObject({
      success: true, document: { scope: { children: [{ contractType: "FIXED_PRICE" }] } },
    });
    expect(parseProjectTransferDocument(doc("1.6", {}))).toMatchObject({ success: true, sourceFormatVersion: "1.6" });
    expect(parseProjectTransferDocument(doc("1.6", { contractType: "EFFORT_BASED" }))).toMatchObject({
      success: false, issues: [{ path: ["scope", "children", 0, "contractType"] }],
    });
    expect(parseProjectTransferDocument(doc("1.7", { contractType: "OTHER" })).success).toBe(false);
  });
});

describe("breaking product rename", () => {
  it.each(["scopedelta.project-transfer", "scopedelta.project-intake"])("refuses old format %s with migration guidance", format => {
    const result = parseProjectTransferDocument({ format, formatVersion: format.endsWith("intake") ? "1.0" : "1.2", project: { code: "T", name: "Transfer" } });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ["format"], message: expect.stringContaining("unsupported") })]));
  });
  it("refuses the old source application in a newly named format", () => {
    const result = parseProjectTransferDocument({ format: "scopesigma.project-transfer", formatVersion: "1.2", project: { code: "T", name: "Transfer" }, source: { kind: "EXPORT", application: "ScopeDelta" } });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ["source", "application"], message: expect.stringContaining("unsupported") })]));
  });
});

describe("PERT and project transfer versions", () => {
  const line = { label: "Wiring", optimisticHours: "8", mostLikelyHours: "10", pessimisticHours: "18" };
  const file = (formatVersion: string, lines = [line]) => ({
    format: formatVersion === "1.0" ? "scopesigma.project-intake" : "scopesigma.project-transfer",
    formatVersion, project: { code: "PERT", name: "PERT estimates" },
    changeSet: { reasonCode: "OTHER", internalReason: "Synthetic format check" },
    scope: { type: "GROUP", ref: "root", title: "Root", children: [{
      type: "WORK_PACKAGE", ref: "line", title: "Electrical", estimate: {
        model: "pert", inputs: { lines }, phaseAllocation: { mode: "HOURS", rows: [] },
      },
    }] },
  });

  it.each(["1.0", "1.1", "1.2"])("requires 1.3 for PERT in a %s file", version => {
    expect(parseProjectTransferDocument(file(version))).toMatchObject({ success: false, issues: [
      { path: ["scope", "children", 0, "estimate", "model"], message: "PERT estimates need formatVersion 1.3." },
    ] });
  });

  it("advertises PERT confidence as optional in the transfer JSON Schema", () => {
    const schema = JSON.parse(generateProjectTransferSchema());
    const workPackage = schema.$defs.scopeItem.oneOf.find((item: { properties: { type: { const: string } } }) => item.properties.type.const === "WORK_PACKAGE");
    const pert = workPackage.properties.estimate.oneOf.find((variant: { properties: { model: { const: string } } }) => variant.properties.model.const === "pert");
    expect(pert.properties.inputs).toMatchObject({
      required: ["lines"], properties: { confidenceLevel: { default: "P80" } },
    });
  });

  it("admits PERT with default confidence and validates the bounded line array", () => {
    expect(parseProjectTransferDocument(file("1.3"))).toMatchObject({ success: true, sourceFormatVersion: "1.3",
      document: { scope: { children: [{ estimate: { model: "pert", inputs: { confidenceLevel: "P80", lines: [line] } } }] } } });
    for (const lines of [[], Array.from({ length: 1_000 }, () => line)]) {
      expect(parseProjectTransferDocument(file("1.3", lines))).toMatchObject({ success: false, issues: [
        { path: ["scope", "children", 0, "estimate", "inputs", "lines"] },
      ] });
    }
  });
});

describe("ADR-108 Service and Admin duration transfer versions", () => {
  const estimates = {
    service: { model: "service", inputs: { baseHours: "24", complexity: "MEDIUM", experienced: true, fteCount: "2", machineTimeNeeded: true, commercialMode: "FIXED", commercialBufferRate: "0.1" } },
    admin_duration: { model: "admin_duration", inputs: { hoursPerWeek: "33", durationWorkingDays: "180", fteCount: "1", shareRatio: "1", commercialMode: "EFFORT_DRIVEN" } },
  };
  const file = (formatVersion: string, estimate: Record<string, unknown>) => ({ format: "scopesigma.project-transfer", formatVersion, project: { code: "S", name: "Service" },
    scope: { type: "GROUP", ref: "root", title: "Root", children: [{ type: "WORK_PACKAGE", ref: "wp", title: "Leaf", estimate: { ...estimate, phaseAllocation: { mode: "HOURS", rows: [] } } }] } });
  it.each(Object.keys(estimates))("reads %s only from 1.5 files", key => {
    const estimate = estimates[key as keyof typeof estimates];
    expect(parseProjectTransferDocument(file("1.5", estimate))).toMatchObject({ success: true, sourceFormatVersion: "1.5",
      document: { scope: { children: [{ estimate: { model: key } }] } } });
    for (const version of ["1.1", "1.2", "1.3", "1.4"]) {
      expect(parseProjectTransferDocument(file(version, estimate))).toMatchObject({ success: false, issues: [
        { path: ["scope", "children", 0, "estimate", "model"], message: "Service and Admin duration estimates need formatVersion 1.5." },
      ] });
    }
  });
  it("rejects unknown and invalid calculator inputs", () => {
    expect(parseProjectTransferDocument(file("1.5", { model: "service", inputs: { ...estimates.service.inputs, knowledgeTransfer: true } })).success).toBe(false);
    expect(parseProjectTransferDocument(file("1.5", { model: "admin_duration", inputs: { ...estimates.admin_duration.inputs, shareRatio: "1.5" } })).success).toBe(false);
  });
  it("rejects a buffer rate without the buffer, like Direct Hours", () => {
    for (const estimate of Object.values(estimates)) {
      const result = parseProjectTransferDocument(file("1.5", { ...estimate, inputs: { ...estimate.inputs, commercialMode: "EFFORT_DRIVEN", commercialBufferRate: "0.1" } }));
      expect(result).toMatchObject({ success: false, issues: [{ message: "EFFORT_DRIVEN takes no commercialBufferRate; use null or omit it." }] });
      expect(parseProjectTransferDocument(file("1.5", { ...estimate, inputs: { ...estimate.inputs, commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null } })).success).toBe(true);
    }
  });
});
describe("phase milestone transfer fields", () => {
  const doc = (formatVersion: string, fields: Record<string, unknown> = {}) => ({
    format: "scopesigma.project-transfer", formatVersion, project: { code: "T", name: "Transfer" },
    phases: [{ ref: "parent", name: "Parent", children: [{ ref: "test", name: "Test", ...fields }] }],
  });

  it("accepts 1.7 files without milestones and only accepts milestone fields in 1.8", () => {
    expect(parseProjectTransferDocument(doc("1.7"))).toMatchObject({ success: true, sourceFormatVersion: "1.7" });
    const fields = { endsWithMilestone: true, milestoneLabel: "123456789012" };
    expect(parseProjectTransferDocument(doc("1.8", fields))).toMatchObject({ success: true, document: {
      phases: [{ children: [fields] }],
    } });
    expect(parseProjectTransferDocument(doc("1.7", fields))).toMatchObject({
      success: false, issues: [{ path: ["phases", 0, "children", 0, "endsWithMilestone"] }],
    });
    for (const milestoneLabel of ["", " MHO ", "1234567890123"]) {
      expect(parseProjectTransferDocument(doc("1.8", { milestoneLabel })).success).toBe(false);
    }
  });
});
