import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditingEstimateValues, EditingSnapshot } from "@/contracts/editing";
import { EditingRequestError, loadEditing, useEditingSave } from "@/features/editing/api";
import { ConflictPanel } from "@/features/editing/conflict-panel";
import { reapplyEstimateProposal } from "@/features/editing/estimate-reapply";
import { CalculatorInputs, EstimateEditor } from "@/features/editing/estimate-editor";
import { ScopeEditor } from "@/features/editing/scope-editor";

vi.mock("@/features/editing/api", async importOriginal => ({
  ...await importOriginal<typeof import("@/features/editing/api")>(), useEditingSave: vi.fn(), loadEditing: vi.fn(),
}));
vi.mock("@/features/editing/conflict-panel", async importOriginal => {
  const actual = await importOriginal<typeof import("@/features/editing/conflict-panel")>();
  return { ...actual, ConflictPanel: vi.fn(actual.ConflictPanel) };
});
vi.mock("@/features/editing/estimate-reapply", async importOriginal => {
  const actual = await importOriginal<typeof import("@/features/editing/estimate-reapply")>();
  return { ...actual, reapplyEstimateProposal: vi.fn(actual.reapplyEstimateProposal) };
});

const numericNote = "Use digits and a dot (.) for decimals, with up to 2 decimal places. Commercial buffer is a percentage from 0 to 999.99; the % sign is added for you.";
const blankNote = "A blank field can mean something different from 0, so enter 0 when you mean zero.";
const allocationNote = "Enter hours or a percentage of expected hours (up to 6 decimal places for hours). Only the hours are saved, so they stay fixed later. Click Allocate remaining to fill in leftover hours, or enter 0 for a zero-hour row.";
const overrideNote = "Replaces the calculated expected effort. Enter 0 or more hours and a reason. Commercial mode still controls whether a buffer is added.";
const staffingNote = "Each percentage is an independent FTE need (20% = 0.2 FTE, 200% = 2 FTE). Rows do not need to add up to 100%, and they never change estimate hours. Demand hours use phase working days × 7.1 h/day (older undated phases keep their saved duration).";

function fixture(family: "legacy_psp" | "direct_hours"): EditingSnapshot {
  const values: EditingEstimateValues = { modelVersionId: "model-v2", lookupSetVersionIds: family === "legacy_psp" ? ["base-v1", "planning-v1"] : [],
    inputsJson: family === "legacy_psp" ? { workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "", novelty: "0.5", integration: "2", safety: "1.25", reusePercent: "25",
      overheadHours: "", documentationHours: "0", officeTestingHours: "0", machineTestingHours: "0", riskLikelihood: null, riskImpact: "7.5", commercialMode: "FIXED", commercialBufferRate: "0",
      selectedEffortOverride: { hours: "0", reason: "Approved example", sourceFormula: null } }
      : { directEffortHours: "0", commercialMode: "FIXED", commercialBufferRate: "0", sourceFormula: null, sourceKind: "DIRECT" },
    allocations: [{ allocationTargetKey: "EXPECTED_TOTAL", phaseId: "phase", phaseRevisionId: "phase-r1", hours: "0", sortOrder: 0 }] };
  return { project: { id: "project", code: "TEST", name: "Synthetic help test", status: "ACTIVE", hidden: false, changeSequence: 1 }, sequence: 1,
    items: [{ id: "item", revisionId: "item-r1", revisionNumber: 1,
      values: { nodeType: "WORK_PACKAGE", parentScopeItemId: null, sortOrder: 0, title: "Help example", outlineCode: null, description: null, actualEffortHours: null, completionPercent: null, contractType: null,
        departmentId: null, statusCode: null, tagIds: [], dimensionValueIds: [], resourceAssignments: [
          { resourceTypeId: "resource", phaseId: "phase", phaseRevisionId: "phase-r1", assignmentUnits: "2", sortOrder: 0 },
          { resourceTypeId: "resource", phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: 1 },
        ] },
      estimate: { projectSequence: 1, id: "estimate", revisionId: "estimate-r1", revisionNumber: 1, expectedEffortHours: "0", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "0", values } }],
    phases: [{ id: "phase", revisionId: "phase-r1", revisionNumber: 1, isCurrent: true, values: { parentPhaseId: null, phaseCode: null, name: "Implementation", sortOrder: 0,
      startDate: null, finishDate: null, workingDurationMinutes: null, calendarName: null, notes: null, endsWithMilestone: false, milestoneLabel: null } }],
    models: [{ id: "model-v2", familyKey: family, name: family, version: "260722-v2", editable: true, inputSchema: {}, lookupSetVersionIds: values.lookupSetVersionIds,
      allocationTargets: [{ key: "EXPECTED_TOTAL", metricCategory: "EXPECTED", policy: "REQUIRED" }] }],
    lookups: [], tags: [], dimensions: [], resourceTypes: [{ id: "resource", key: "PLC", name: "PLC", sortOrder: 0 }], departments: [], changeSets: [], reasonCodes: [], staffingSetting: { productiveHoursPerDay: "7.1", revisionId: null }, weeklyHoursSetting: { enabled: false, revisionId: null } };
}

function render(children: ReactNode) {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, children));
}
const decode = (text: string) => text.replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
function control(markup: string, label: string) {
  const result = [...markup.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)].find(match => match[0].includes(`aria-label="${label}"`));
  expect(result, `Control ${label}`).toBeDefined();
  return result![0];
}
function descriptions(markup: string, input: string) {
  const ids = input.match(/aria-describedby="([^"]+)"/)?.[1]?.split(" ") ?? [];
  expect(ids.length).toBeGreaterThan(0);
  return ids.map(id => {
    const match = [...markup.matchAll(/<(?:small|p)\b[^>]*id="([^"]+)"[^>]*>([^<]*)<\//g)].find(match => match[1] === id);
    expect(match, `Description ${id} resolves`).toBeDefined();
    return decode(match![2]!);
  });
}
function estimateMarkup(snapshot: EditingSnapshot) {
  return render(createElement(EstimateEditor, { snapshot, item: snapshot.items[0]!, changeSetId: "change-set", onClose: vi.fn(), onSaved: vi.fn() }));
}

beforeEach(() => vi.mocked(useEditingSave).mockReturnValue({ busy: false, uncertain: false, error: null, submittedValues: undefined, reset: vi.fn(), save: vi.fn() }));

it("keeps the calculation validation available through Shift+Enter", () => {
  const markup = estimateMarkup(fixture("direct_hours"));
  expect(markup).toMatch(/<button[^>]*aria-keyshortcuts="Shift\+Enter"[^>]*>Validate calculation<\/button>/);
});

describe("Legacy type reset", () => {
  it.each(["Robot task", "Historical unlisted type", ""])("always offers blank alongside the saved type %s", type => {
    const snapshot = fixture("legacy_psp"); snapshot.items[0]!.estimate!.values.inputsJson.workPackageType = type;
    const markup = estimateMarkup(snapshot);
    expect(markup).toMatch(/<option value=""[^>]*>Blank \(no type\)<\/option>/);
    if (type) expect(markup).toContain(`value="${type}" selected=""`);
  });
  it("keeps the original unlisted historical type after choosing a listed type", () => {
    const snapshot = fixture("legacy_psp");
    const markup = render(createElement(CalculatorInputs, { model: snapshot.models[0]!, values: snapshot.items[0]!.estimate!.values.inputsJson,
      originalType: "Historical unlisted type", onChange: vi.fn() }));
    expect(markup).toContain('<option value="Historical unlisted type">Historical unlisted type</option>');
    expect(markup).toContain('<option value="">Blank (no type)</option>');
  });
  it.each(["", "M", "40", "Q"])("keeps blank type and size %s, blocking only unknown text", size => {
    const snapshot = fixture("legacy_psp"), values = snapshot.items[0]!.estimate!.values.inputsJson;
    Object.assign(values, { workPackageType: "", sizeOrDirectHours: size });
    const markup = estimateMarkup(snapshot);
    expect(markup).toContain('<option value="" selected="">Blank (no type)</option>');
    expect(control(markup, "Size or direct hours")).toContain(`value="${size}"`);
    const button = markup.match(/<button[^>]*>Validate calculation<\/button>/)![0];
    expect(button.includes('disabled=""')).toBe(size === "Q");
  });
});

describe("phase picker labels", () => {
  it.each(["scope", "estimate"] as const)("renders current and pinned historical choices in the %s editor", kind => {
    const snapshot = fixture("direct_hours"), old = snapshot.phases[0]!;
    old.isCurrent = false;
    snapshot.phases.push({ ...old, isCurrent: true, revisionId: "phase-current", revisionNumber: 2 });
    const markup = kind === "estimate" ? estimateMarkup(snapshot)
      : render(createElement(ScopeEditor, { snapshot, item: snapshot.items[0]!, changeSetId: "change-set", onClose: vi.fn(), onSaved: vi.fn() }));
    expect(markup).toContain('<option value="phase-current">Implementation</option>');
    expect(markup).toContain('<option value="phase-r1" selected="">Implementation · pinned historical revision</option>');
    expect(markup).not.toContain("Implementation · r");
  });
  it.each(["scope", "estimate"] as const)("distinguishes duplicate current names in the %s editor", kind => {
    const snapshot = fixture("direct_hours"), phase = snapshot.phases[0]!;
    phase.values.phaseCode = "PLC";
    snapshot.phases.push({ ...phase, id: "second", revisionId: "second-current", values: { ...phase.values, phaseCode: "SW" } });
    const markup = kind === "estimate" ? estimateMarkup(snapshot)
      : render(createElement(ScopeEditor, { snapshot, item: snapshot.items[0]!, changeSetId: "change-set", onClose: vi.fn(), onSaved: vi.fn() }));
    expect(markup).toContain('>Implementation · PLC</option>');
    expect(markup).toContain('>Implementation · SW</option>');
  });
});

describe("creation phase conflict state", () => {
  it("does not rebase a creation draft onto an estimate created after the conflict", async () => {
    const fresh = fixture("direct_hours"), snapshot = structuredClone(fresh);
    snapshot.items[0]!.estimate = null;
    const reset = vi.fn();
    vi.mocked(useEditingSave).mockReturnValue({ busy: false, uncertain: false, submittedValues: undefined, reset, save: vi.fn(),
      error: new EditingRequestError(409, { code: "STALE_REVISION", message: "The phase context changed.", retryable: false,
        details: { phaseId: "phase", currentSnapshot: snapshot } }) });
    vi.mocked(loadEditing).mockResolvedValueOnce(fresh);
    vi.mocked(reapplyEstimateProposal).mockClear();
    vi.mocked(ConflictPanel).mockClear();
    estimateMarkup(snapshot);
    const conflict = vi.mocked(ConflictPanel).mock.calls[0]![0];
    const proposed = structuredClone(conflict.proposed);
    conflict.onReapply();
    // Await the fresh read and its already-registered rebase continuation.
    await vi.mocked(loadEditing).mock.results.at(-1)!.value;
    expect(loadEditing).toHaveBeenLastCalledWith(snapshot.project.id);
    expect(reapplyEstimateProposal).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
    expect(conflict.proposed).toEqual(proposed);
    expect(snapshot.items[0]!.estimate).toBeNull();
  });
  it.each(["scope", "estimate"] as const)("renders recovery for a new %s without a saved revision", kind => {
    const snapshot = fixture("direct_hours");
    snapshot.items[0]!.estimate = null;
    vi.mocked(useEditingSave).mockReturnValue({ busy: false, uncertain: false, submittedValues: undefined, reset: vi.fn(), save: vi.fn(),
      error: new EditingRequestError(409, { code: "STALE_REVISION", message: "The phase context changed.", retryable: false,
        details: { phaseId: "phase", currentSnapshot: snapshot } }) });
    const markup = kind === "estimate" ? estimateMarkup(snapshot)
      : render(createElement(ScopeEditor, { snapshot, changeSetId: "change-set", onClose: vi.fn(), onSaved: vi.fn() }));
    expect(markup).toContain("A phase changed while you were editing");
    expect(markup).toContain("Reapply proposed changes</button>");
    expect(markup).not.toContain("has been retired");
    expect(markup).toMatch(/<fieldset(?=[^>]*disabled="")(?=[^>]*class="editing-fields-reset")[^>]*>/);
  });
});

describe("ULL-30 approved editor help", () => {
  it("renders and associates every Legacy field help and shared note without normalizing blanks or zero", () => {
    const snapshot = fixture("legacy_psp"), markup = estimateMarkup(snapshot);
    const helps = [
      ["Novelty", "Weight of 0 or more. Adds base hours × weight × 0.3. Leave blank for 0."],
      ["Integration", "Weight of 0 or more. Adds base hours × weight × 0.2. Leave blank for 0."],
      ["Safety", "Weight of 0 or more. Adds base hours × weight × 0.2. Leave blank for 0."],
      ["Risk likelihood", "0 or more. Uncertainty = likelihood × impact / 25. Leave blank to turn off uncertainty."],
      ["Risk impact", "0 or more. Risk bias = impact / 5. Leave blank to turn off uncertainty and bias. Changes scenarios only when likelihood is above 0."],
      ["Size or direct hours", "Enter XS, S, M, L, XL, or 0 or more base hours. Leave blank for 0 base and planning hours (extra hours still apply). Entering a number adds no planning hours."],
      ["Reuse · %", "0 to 100%. Cuts base hours and weight additions by this percentage. Leave blank for 0."],
      ...["Overhead", "Documentation", "Office testing", "Machine testing"].map(label => [`${label} · h`, "0 or more extra hours added after reuse. Leave blank for 0."]),
      ["Commercial buffer · %", "Enter 20 to add 20% to expected effort. 0 adds no buffer, while still using PERT effort."],
    ];
    for (const [label, help] of helps) {
      const described = descriptions(markup, control(markup, label!));
      expect(described).toContain(help);
      if (label === "Size or direct hours") expect(described).not.toContain(`${numericNote} ${blankNote}`);
      else expect(described).toContain(`${numericNote} ${blankNote}`);
    }
    expect(descriptions(markup, control(markup, "Commercial mode"))).toContain("The buffer option uses weighted expected effort (PERT) even at 0% buffer. The no-buffer option uses likely effort. An approved override replaces this choice.");
    for (const label of ["Override effort · h", "Override reason"]) expect(descriptions(markup, control(markup, label))).toContain(overrideNote);
    const checkbox = markup.match(/<input[^>]*type="checkbox"[^>]*>/)![0];
    expect(descriptions(markup, checkbox)).toContain(overrideNote);
    for (const label of ["Allocation 1 hours", "Allocation 1 percent of expected hours"]) {
      expect(descriptions(markup, control(markup, label))).toContain(allocationNote);
    }
    expect(control(markup, "Size or direct hours")).toContain('value=""');
    expect(control(markup, "Risk likelihood")).toContain('value=""');
    expect(control(markup, "Override effort · h")).toContain('value="0"');
    expect(markup).not.toMatch(/0 = no, 1 = yes|approved calculator scale/);
  });

  it.each(["legacy_psp", "direct_hours"] as const)("keeps %s option enum values with its approved family labels and zero-buffer help", family => {
    const markup = estimateMarkup(fixture(family));
    const direct = family === "direct_hours";
    expect(markup).toContain(`<option value="EFFORT_DRIVEN">${direct ? "Entered effort · no buffer" : "Likely effort · no buffer"}</option>`);
    expect(markup).toContain(`<option value="FIXED" selected="">${direct ? "Entered effort + buffer" : "PERT effort + buffer"}</option>`);
    expect(control(markup, "Commercial buffer · %")).toContain('value="0"');
    if (direct) {
      expect(descriptions(markup, control(markup, "Direct expected effort · h"))).toEqual(expect.arrayContaining([`${numericNote} ${blankNote}`, "Enter expected hours directly (0 is allowed; blank is not). The buffer option adds commercial buffer on top."]));
      expect(descriptions(markup, control(markup, "Commercial buffer · %"))).toContain("Enter 20 to add 20% to entered effort. 0 adds no buffer.");
      expect(markup).not.toMatch(/PERT|Novelty|Risk likelihood|Approved effort override/);
    }
    expect(markup).not.toMatch(/>Effort driven<|>Fixed buffer rate</);
  });

  it.each(["legacy_psp", "direct_hours"] as const)("preserves %s field errors alongside approved help", family => {
    const snapshot = fixture(family), direct = family === "direct_hours", key = direct ? "directEffortHours" : "novelty";
    snapshot.items[0]!.estimate!.values.inputsJson[key] = "-1";
    const error = new EditingRequestError(422, { code: "INVALID_INPUT", message: "Check input", retryable: false,
      details: { calculationCode: "INVALID_INPUT", issues: [{ path: [key], message: "Enter a non-negative decimal" }] } });
    vi.mocked(useEditingSave).mockReturnValue({ busy: false, uncertain: false, error, submittedValues: snapshot.items[0]!.estimate!.values, reset: vi.fn(), save: vi.fn() });
    const markup = estimateMarkup(snapshot), input = control(markup, direct ? "Direct expected effort · h" : "Novelty");
    expect(input).toContain('aria-invalid="true"');
    expect(descriptions(markup, input)).toEqual(expect.arrayContaining([`${numericNote} ${blankNote}`,
      direct ? "Enter expected hours directly (0 is allowed; blank is not). The buffer option adds commercial buffer on top." : "Weight of 0 or more. Adds base hours × weight × 0.3. Leave blank for 0.",
      "Enter a non-negative decimal"]));
    expect(control(markup, "Commercial buffer · %")).not.toContain("aria-invalid");
    expect(markup).toContain('role="alert"');
  });

  it("associates staffing help and assignment errors, and preserves independent percentages and qualitative requirements", () => {
    const snapshot = fixture("direct_hours"), item = snapshot.items[0]!;
    const error = new EditingRequestError(422, { code: "INVALID_INPUT", message: "Check assignment", retryable: false,
      details: { issues: [{ path: ["patch", "resourceAssignments", 0, "assignmentUnits"], message: "Enter positive FTE" }] } });
    vi.mocked(useEditingSave).mockReturnValue({ busy: false, uncertain: false, error, submittedValues: item.values, reset: vi.fn(), save: vi.fn() });
    const markup = render(createElement(ScopeEditor, { snapshot, item, changeSetId: "change-set", onClose: vi.fn(), onSaved: vi.fn() }));
    const assignment = control(markup, "Assignment 1 · %");
    expect(assignment).toContain('value="200"');
    expect(assignment).toContain('aria-invalid="true"');
    expect(descriptions(markup, assignment)).toEqual(expect.arrayContaining([staffingNote, "Enter a percentage above 0 (up to 2 decimal places) for the chosen phase. Blank and 0 are not allowed.", "Enter positive FTE"]));
    expect(control(markup, "Phase for resource 1")).not.toContain("aria-describedby");
    for (const checkbox of markup.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)) {
      const described = descriptions(markup, checkbox[0]);
      expect(described).toContain("Need without an FTE number.");
      expect(described).not.toContain(staffingNote);
    }
    expect(markup).toContain('<option value="">No phase</option>');
    expect(markup).toContain('<span class="sr-only">Qualitative only</span>');
    expect(control(markup, "Assignment 2 · %")).toContain('disabled=""');
    expect(control(markup, "Assignment 2 · %")).toContain('value=""');
  });
});

describe("D-087 editor presentation", () => {
  it.each(["direct_hours", "legacy_psp"] as const)("normalizes saved %s decimals without making an untouched editor dirty", family => {
    const snapshot = fixture(family), estimate = snapshot.items[0]!.estimate!;
    for (const [key, value] of Object.entries(estimate.values.inputsJson)) if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)) estimate.values.inputsJson[key] = `${value}000000`.replace(/^(\d+)000000$/, "$1.000000");
    estimate.values.allocations[0]!.hours = "0.000000";
    const markup = estimateMarkup(snapshot);
    expect(control(markup, "Allocation 1 hours")).toContain('value="0"');
    expect(markup).toContain('<span class="sr-only">Allocation 1 target<span class="required-marker" aria-hidden="true">*</span></span>');
    expect(markup).toContain('<span class="sr-only">Allocation 1 phase<span class="required-marker" aria-hidden="true">*</span></span>');
    expect(markup).toContain('>Target<span class="required-marker" aria-hidden="true">*</span></span><span>Phase<span class="required-marker" aria-hidden="true">*</span></span><span>Hours<span class="required-marker" aria-hidden="true">*</span></span>');
    const save = [...markup.matchAll(/<button\b[^>]*>Save estimate<\/button>/g)][0]?.[0];
    expect(save).toContain('disabled=""');
    expect(markup).not.toContain('value="0.000000"');
  });
});
