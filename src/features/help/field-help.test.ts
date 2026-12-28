import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateLegacyPsp as calculateLegacyPspV1 } from "@/domain/calculators/versions/260722-v1/legacy-psp";
import { isFeatureTag } from "@/domain/workspace/project-view";
import { calculateLegacyPsp } from "@/domain/calculators/versions/260722-v2/legacy-psp";
import { calculateDirectHours } from "@/domain/calculators/versions/260722-v2/direct-hours";
import { Field } from "@/features/editing/editor-modal";
import { fieldHelp, columnHelp, columnFieldHelp } from "./field-help";
import { FieldHelp } from "./field-help-trigger";
import { FieldHelpControl } from "./field-help-control";

const preference = vi.hoisted(() => ({ enabled: true }));
vi.mock("./help-preference", () => ({ useFieldHelp: () => preference.enabled, setFieldHelp: vi.fn() }));
afterEach(() => { preference.enabled = true; });

describe("D-099 field help catalog and rendering", () => {
  it("has all three non-empty explanatory parts and a title for every entry", () => {
    for (const entry of Object.values(fieldHelp)) for (const key of ["title", "meaning", "expectedInput", "example"] as const) expect(entry[key].trim()).not.toBe("");
  });
  it("checks the catalog's concrete formula examples against the published calculators", () => {
    const base = { workPackageType: "Robot task", sizeOrDirectHours: "40", commercialMode: "EFFORT_DRIVEN" as const };
    for (const [key, value, component, hours] of [
      ["novelty", "0.5", "novelty_adjustment", "6"], ["integration", "0.5", "integration_adjustment", "4"],
      ["safety", "1.25", "safety_adjustment", "10"], ["reusePercent", "25", "reuse_adjustment", "-10"],
      ["overheadHours", "3", "overhead_hours", "3"], ["documentationHours", "4", "documentation_hours", "4"],
      ["officeTestingHours", "8", "office_testing_hours", "8"], ["machineTestingHours", "6", "machine_testing_hours", "6"],
    ]) {
      const result = calculateLegacyPsp({ ...base, [key!]: value });
      expect(result.components.find(row => row.componentKey === `legacy_psp/${component}`)?.hours).toBe(Number(hours).toFixed(6));
    }
    const sized = calculateLegacyPsp({ ...base, sizeOrDirectHours: "M" });
    expect(sized.trace).toMatchObject({ baseHours: "16.000000", planningHours: "4.000000" });
    expect(calculateLegacyPsp({ ...base, riskLikelihood: "2", riskImpact: "5" }).trace).toMatchObject({ uncertainty: "0.400000", riskBias: "1.000000" });
    expect(calculateDirectHours({ directEffortHours: "40", commercialMode: "FIXED", commercialBufferRate: "0.2", sourceKind: "DIRECT", sourceFormula: null }))
      .toMatchObject({ expectedEffortHours: "40.000000", commercialBufferHours: "8.000000", quotedEffortHours: "48.000000" });
  });
  it("documents all case-insensitive feature categories and recommends FEATURE for new tags", () => {
    for (const id of ["features", "tags", "tagCategory"] as const) {
      const entry = fieldHelp[id];
      for (const category of ["FEATURE", "MVP", "legacy_mvp"]) {
        expect(entry.meaning).toContain(category);
        expect(isFeatureTag({ category } as Parameters<typeof isFeatureTag>[0])).toBe(true);
        expect(isFeatureTag({ category: category.toLowerCase() } as Parameters<typeof isFeatureTag>[0])).toBe(true);
      }
      expect(entry.meaning).toContain("any letter case");
      expect(entry.expectedInput).toMatch(/\bFEATURE\b/);
    }
  });
  it("qualifies numeric base hours with the required type in both published Legacy versions", () => {
    for (const calculate of [calculateLegacyPspV1, calculateLegacyPsp]) {
      const numeric = { workPackageType: "Robot task", sizeOrDirectHours: "40", commercialMode: "EFFORT_DRIVEN" as const };
      expect(calculate(numeric).trace).toMatchObject({ baseHours: "40.000000", planningHours: "0.000000" });
      expect(calculate({ ...numeric, workPackageType: "" }).trace).toMatchObject({ baseHours: "0.000000", planningHours: "0.000000" });
    }
    expect(fieldHelp.sizeOrDirectHours.meaning).toContain("When a work package type is chosen");
    expect(fieldHelp.sizeOrDirectHours.example).toContain("blank type leaves base hours at 0");
  });
  it("uses the implemented likelihood, estimate-indicator, reason and quoted-total wording", () => {
    expect(fieldHelp.riskLikelihood.expectedInput).toContain("there is no upper limit");
    expect(fieldHelp.riskLikelihood.expectedInput).not.toContain("0–5");
    expect(fieldHelp.estimate.meaning).toContain("Direct means the work package has a saved estimate");
    expect(fieldHelp.estimate.meaning).toContain("None means it has no estimate yet");
    const reason = "Clarified scope";
    expect(fieldHelp.changeReason.example).toContain(reason);
    expect(fieldHelp.quoted.meaning).toContain("Expected effort + contingency + commercial buffer");
    expect(fieldHelp.quoted.meaning).toContain("set contingency to 0");
    expect(fieldHelp.quoted.example).toBe("40 h expected + 0 h contingency + 8 h commercial buffer = 48 h quoted.");
    const legacy = calculateLegacyPsp({ workPackageType: "Robot task", sizeOrDirectHours: "40", commercialMode: "FIXED", commercialBufferRate: "0.2" });
    const direct = calculateDirectHours({ directEffortHours: "40", commercialMode: "FIXED", commercialBufferRate: "0.2", sourceKind: "DIRECT", sourceFormula: null });
    for (const result of [legacy, direct]) expect(result).toMatchObject({ expectedEffortHours: "40.000000", contingencyHours: "0.000000", commercialBufferHours: "8.000000", quotedEffortHours: "48.000000" });
  });
  it("describes Estimates tab columns as read-only saved values", () => {
    for (const [column, id] of Object.entries(columnHelp)) {
      if (!id || !(column.startsWith("input:") || column === "review:model")) continue;
      const entry = columnFieldHelp(id);
      expect(entry.meaning).toMatch(/^Shows /);
      expect(entry.expectedInput).toMatch(/^Read-only here/);
      expect(entry.expectedInput).not.toMatch(/Choose|Enter|Enable/);
    }
    expect(columnFieldHelp("calculatorVersion").meaning).toContain("Shows which calculator version this estimate uses");
    expect(fieldHelp.calculatorVersion.expectedInput).toMatch(/^Choose /);
  });
  it("resolves every literal wired ID and grid mapping against the catalog", () => {
    const directory = resolve("src/features");
    const wired = readdirSync(directory, { recursive: true }).filter(file => typeof file === "string" && file.endsWith(".tsx"))
      .flatMap(file => [...readFileSync(resolve(directory, String(file)), "utf8").matchAll(/(?:helpKey|<FieldHelp id)="([^"]+)"/g)].map(match => match[1]!));
    expect(wired.length).toBeGreaterThan(35);
    for (const id of [...wired, ...Object.values(columnHelp)]) expect(fieldHelp).toHaveProperty(id!);
    for (const key of ["novelty", "integration", "safety", "reusePercent", "overheadHours", "documentationHours", "officeTestingHours", "machineTestingHours", "riskLikelihood", "riskImpact"]) expect(columnHelp[`input:${key}`]).toBe(key);
  });
  it("routes saved-state explanations through the shared help component", () => {
    const directory = resolve("src/features");
    const consumers = readdirSync(directory, { recursive: true }).filter((file): file is string => typeof file === "string" && file.endsWith(".tsx"))
      .filter(file => /\bsavedStateExplanation\b/.test(readFileSync(resolve(directory, String(file)), "utf8")));
    expect(consumers).toEqual(["shell/saved-state.tsx"]);
    expect(readFileSync(resolve(directory, consumers[0]!), "utf8")).not.toMatch(/\btitle\s*=/);
  });
  it("renders compact non-submit triggers when on and none when off", () => {
    const render = () => renderToStaticMarkup(createElement(FieldHelp, { id: "novelty" }));
    expect(render()).toContain('type="button"');
    expect(render()).toContain('<span class="sr-only">Help: Novelty</span>');
    expect(render()).not.toContain('role="tooltip"');
    const header = renderToStaticMarkup(createElement(FieldHelp, { id: "expected", inHeader: true }));
    expect(header).toContain('aria-label="Help: Expected (h)"');
    expect(header).not.toContain('class="sr-only"');
    preference.enabled = false; expect(render()).toBe("");
    const control = renderToStaticMarkup(createElement(FieldHelpControl));
    expect(control).toContain('aria-pressed="false"'); expect(control).toContain("Off");
  });
  it.each([true, false])("keeps explicit label/control, inline help and validation associations when enabled=%s", enabled => {
    preference.enabled = enabled;
    const markup = renderToStaticMarkup(createElement(Field, { label: "Novelty", helpKey: "novelty", help: "Existing inline note", error: "Existing validation" },
      createElement("input", { "aria-label": "Existing name", "aria-describedby": "existing-note", defaultValue: "0.5" })));
    const label = markup.match(/<label for="([^"]+)"><span>Novelty<\/span><\/label>/)!;
    expect(label).not.toBeNull();
    expect(markup).toContain(`id="${label[1]}"`);
    expect(markup).toContain('aria-label="Existing name"');
    expect(markup).toContain('aria-invalid="true"');
    expect(markup).toMatch(/aria-describedby="existing-note [^"]+ [^"]+"/);
    expect(markup).toContain("Existing inline note"); expect(markup).toContain("Existing validation");
    expect(markup.includes('<span class="sr-only">Help: Novelty</span>')).toBe(enabled);
    expect(markup).not.toMatch(/<label[^>]*>[^]*?<button[^]*?<\/label>/);
  });
  it("documents phase-filter hour sharing, resource-only 0 h and whole-work-package figures (#1038)", () => {
    expect(fieldHelp.expected.meaning).toContain("selected phases");
    expect(fieldHelp.expected.meaning).toContain("0 h");
    expect(fieldHelp.quoted.meaning).toContain("not split by phase");
    expect(fieldHelp.actualEffortColumn.meaning).toContain("not split by phase");
    expect(fieldHelp.phases.meaning).toContain("0 h");
  });
});
