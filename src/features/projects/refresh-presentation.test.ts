import { describe, expect, it } from "vitest";
import type { RefreshChange, RefreshConflict, RefreshPreview } from "@/domain/project-refresh/types";
import { refreshPresentationNames } from "@/application/project-refresh-presentation";
import { analyzeRefreshFile, fixtureIdentity, refreshFixture, pid, sid } from "@/domain/project-refresh/fixtures";
import { planProjectRefresh } from "@/domain/project-refresh/plan";
import { refreshAfterTotalsNote, refreshChangeLabel, refreshNumber, refreshPresentation } from "./refresh-presentation";

function fixture() {
  const base = refreshFixture(), local = structuredClone(base), file = structuredClone(base);
  local.scope!.children![0]!.title = "Current branch";
  const names = refreshPresentationNames(base, local, file);
  const conflict: RefreshConflict = { id: `C:scope:${sid(4)}:title`, subject: { kind: "scope", ref: sid(4), title: "X", path: "/scope/children/0/children/0" }, unit: "title", base: "X", local: "Local X", file: "File X", required: true };
  const preview: Parameters<typeof refreshPresentation>[0] = { names, conflicts: [conflict], resolutions: {}, warnings: [], errors: [], calculationDifferences: [] };
  return { base, local, file, names, conflict, preview, display: refreshPresentation(preview) };
}
const issue = (rule: string, ref: string, message: string, kind = "scope"): RefreshPreview["warnings"][number] => ({ id: `${rule}:${kind}:${ref}`, rule, path: "/scope", paths: ["/scope"], message, messages: [], truncatedMessageCount: 0 });
const plain = (text: string) => { expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i); expect(text).not.toMatch(/[A-Z]{2,}_[A-Z_]+/); expect(text).not.toContain("C:scope:"); };

describe("refresh presentation", () => {
  it("presents retired-choice definition and association errors with names and setup guidance", () => {
    const { base, local, file } = fixture();
    local.tags![0]!.retired = true; file.tags![0]!.retired = true;
    const target = file.scope!.children![0]!;
    if (target.type !== "GROUP" || target.children![0]!.type !== "WORK_PACKAGE") throw new Error("Expected fixture work package");
    target.children![0]!.tags = [{ category: "FEATURE", name: "Safety" }];
    file.resourceTypes![0]!.retired = true;
    const result = planProjectRefresh({ base, local, file: analyzeRefreshFile(file), identity: fixtureIdentity(base, local) });
    const display = refreshPresentation({ ...result, names: refreshPresentationNames(base, local, file) });
    const membership = display.error(result.errors.find(e => e.rule === "E22")!);
    expect(membership).toContain('Work package Root › Current branch › X: Item "X" cannot add retired tag "FEATURE: Safety"');
    const definition = display.error(result.errors.find(e => e.rule === "E19")!);
    expect(definition).toContain('Resource type Software: Resource type "Software" cannot be retired through refresh.');
    for (const message of [membership, definition]) { expect(message).toContain("Retire or rename choices in Project setup, then export again."); plain(message); }
  });
  it("uses plain change labels and merge-unit names", () => {
    expect(["ADDED", "RETIRED", "MOVED", "RENAMED", "RENUMBERED", "RESORTED", "MODIFIED", "TAGS", "DIMENSIONS", "RESOURCES", "ESTIMATE_ADDED", "RE_ESTIMATED", "RECALCULATED"].map(refreshChangeLabel))
      .toEqual(["Added", "Retired", "Moved", "Renamed", "Renumbered", "Re-sorted", "Modified", "Tags", "Dimensions", "Resources", "Estimate added", "Re-estimated", "Recalculated"]);
    const { display } = fixture();
    expect(["title", "outlineCode", "description", "discipline", "statusCode", "parent", "children", "estimate", "existence", "dates", "phaseCode", "external", "workingDurationMinutes", "calendarName", "notes", "name"].map(key => display.unit(key)))
      .toEqual(["Title", "Outline code", "Description", "Department/Expertise", "Status", "Parent", "Order of children", "Estimate", "Keep or retire this branch", "Dates", "Phase code", "External id", "Working duration", "Calendar", "Notes", "Name"]);
  });
  it("builds kind-qualified current names and file diagnostic locations without changing documents", () => {
    const { base, local, file } = fixture();
    local.scope!.children!.push({ ref: "new-local", type: "GROUP", title: "Local addition" });
    file.phases!.push({ ref: "new-phase", name: "New phase" });
    const before = JSON.stringify([base, local, file]), names = refreshPresentationNames(base, local, file);
    expect(JSON.stringify([base, local, file])).toBe(before);
    expect(names.items[`scope:${sid(4)}`]).toBe("X"); expect(names.items[`phase:${pid(1)}`]).toBe("Design");
    expect(names.items["scope:new-local"]).toBe("Local addition"); expect(names.items["phase:new-phase"]).toBe("New phase");
    expect(names.paths[`scope:${sid(4)}`]).toBe("Root › Current branch › X");
    expect(names.locations["/scope/children/0"]).toBe(`scope:${sid(2)}`);
  });
  it("never collides when a new scope item and phase have the same file-local ref", () => {
    const { base, local, file, preview } = fixture();
    file.scope!.children!.push({ ref: "new-a", type: "GROUP", title: "Scope A" }); file.phases!.push({ ref: "new-a", name: "Phase A" });
    const display = refreshPresentation({ ...preview, names: refreshPresentationNames(base, local, file) });
    expect(display.value("parent", "new-a")).toBe("Root › Scope A");
    expect(display.value("parent", "new-a", { kind: "phase" })).toBe("Phase A");
    expect(display.unit("resource:SW|new-a")).toBe("Resource Software (phase Phase A)");
  });
  it("disambiguates equal titles by hierarchy, outline code, then deterministic ordinals everywhere", () => {
    const { base, local, file, preview } = fixture();
    const nodes = [{ ref: "new-a", type: "GROUP" as const, title: "Twin", outlineCode: "1" }, { ref: "new-b", type: "GROUP" as const, title: "Twin", outlineCode: "2" }, { ref: "new-c", type: "GROUP" as const, title: "Twin" }, { ref: "new-d", type: "GROUP" as const, title: "Twin" }];
    file.scope!.children!.push(...nodes);
    const names = refreshPresentationNames(base, local, file), display = refreshPresentation({ ...preview, names });
    expect(nodes.map(row => display.name(row.ref))).toEqual(["Root › Twin (outline 1)", "Root › Twin (outline 2)", "Root › Twin (1 of 2)", "Root › Twin (2 of 2)"]);
    expect(display.value("parent", "new-a")).toBe(display.name("new-a"));
    expect(display.value("children", ["new-a", "new-b"])).toBe("Root › Twin (outline 1), Root › Twin (outline 2)");
    expect(display.changeTitle({ kind: "scope", ref: "new-a", title: "Twin" } as RefreshChange)).toBe(display.name("new-a"));
    expect(display.subject("new-b")).toBe(display.name("new-b"));
    const reversed = { ...names, items: Object.fromEntries(Object.entries(names.items).reverse()) };
    expect(refreshPresentation({ ...preview, names: reversed }).name("new-c")).toBe(display.name("new-c"));
  });
  it("names dimensions, resources and tags while preserving free-form text", () => {
    const { display, names } = fixture();
    expect(display.unit("dimension:machine")).toBe("Dimension Machine");
    expect(display.unit(`resource:SW|${pid(1)}`)).toBe("Resource Software (phase Design)");
    expect(display.unit("resource:SW|-")).toBe("Resource Software (no phase)");
    names.resourceTypes["SW|EE"] = "Software and electrical";
    expect(display.unit(`resource:SW|EE|${pid(1)}`)).toBe("Resource Software and electrical (phase Design)");
    expect(display.unit('tag:["FEATURE","Safety"]')).toBe("Tag FEATURE: Safety");
    expect(display.unit("existence", "resourceType")).toBe("Name");
    expect(display.unit("actualEffortHours")).toBe("Actual effort (h)");
    expect(display.value("statusCode", "USER_TYPED_CODE")).toBe("USER_TYPED_CODE");
    expect(display.value("description", "Keep WORK_PACKAGE exactly.")).toBe("Keep WORK_PACKAGE exactly.");
  });
  it("formats values and totals readably without identity fallbacks or JSON", () => {
    const { display } = fixture();
    expect(display.value("description", null)).toBe("—");
    expect(display.value("parent", sid(2))).toBe("Root › Current branch");
    expect(display.value("children", [sid(4), sid(5)])).toBe("Root › Current branch › X, Root › G › Y");
    expect(display.value("parent", "s-unknown")).toBe("Unknown item");
    expect(display.value("dimension:machine", ["a", "b"])).toBe("A, B");
    expect(display.value("tags", ['["FEATURE","Safety"]'])).toBe("FEATURE: Safety");
    expect(display.value("dates", ["2026-11-01", null])).toBe("Start: 2026-11-01 · Finish: —");
    expect(display.value("external", ["Workbook", "A1"])).toBe("Workbook, A1");
    expect(display.value("existence", false)).toBe("Retire this branch"); expect(display.value("existence", true)).toBe("Keep this branch");
    expect(display.value("nodeType", "WORK_PACKAGE")).toBe("Work package");
    expect(display.value("workingDurationMinutes", "9600.000000")).toBe("160 working hours");
    expect(display.value("workingDurationMinutes", "6000.125000")).toBe("100.00208333 working hours");
    expect(display.totals({ expectedEffortHours: "10.000000", quotedEffortHours: "12.500000" })).toBe("Expected effort: 10 h, Quoted effort: 12.5 h");
    expect(["0", "0.000000", "10.010000"].map(refreshNumber)).toEqual(["0", "0", "10.01"]);
  });
  it("shows inputs, version, commercial wording and stale file totals distinctly even when totals are equal", () => {
    const { display } = fixture();
    const totals = { expectedEffortHours: "10", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "10" };
    const stored = { model: "direct_hours", calculatorVersion: "260722-v1", inputs: { directEffortHours: "10", commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null }, calculated: totals, phaseAllocation: { mode: "HOURS", rows: [] } };
    const file = { ...stored, calculatorVersion: "260722-v2", inputs: { directEffortHours: "20", commercialMode: "FIXED", commercialBufferRate: "0" } };
    const before = display.value("estimate", stored), after = display.value("estimate", file, { source: "file" });
    expect(before).toContain("Model: Direct Hours"); expect(before).toContain("Calculator version: 260722-v1"); expect(before).toContain("Direct expected effort: 10 h");
    expect(before).toContain("Entered effort · no buffer"); expect(before).toContain("Totals (stored): Expected effort: 10 h");
    expect(after).toContain("Calculator version: 260722-v2"); expect(after).toContain("Direct expected effort: 20 h"); expect(after).toContain("Entered effort + buffer"); expect(after).toContain("Commercial buffer: 0 %");
    expect(after).toContain("Totals (from file; will be recalculated on save): Expected effort: 10 h"); expect(after).not.toBe(before);
    plain(before); plain(after);
  });
  it("shows the Admin duration share as a percentage and Service choices as Yes or No", () => {
    const { display } = fixture();
    const admin = display.value("estimate", { model: "admin_duration", inputs: { hoursPerWeek: "33", durationWorkingDays: "190", fteCount: "1", shareRatio: "0.81", commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null }, phaseAllocation: { mode: "HOURS", rows: [] } }, { source: "file" });
    expect(admin).toContain("Share of duration: 81 %"); expect(admin).not.toContain("% %");
    const service = display.value("estimate", { model: "service", inputs: { baseHours: "24", complexity: "MEDIUM", experienced: true, fteCount: "2", machineTimeNeeded: false, commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null }, phaseAllocation: { mode: "HOURS", rows: [] } }, { source: "file" });
    expect(service).toContain("Experienced team: Yes"); expect(service).toContain("Machine time needed: No"); expect(service).toContain("Complexity: Medium");
    plain(admin); plain(service);
  });
  it("uses model-specific legacy wording and readable overrides without inventing absent totals", () => {
    const { display } = fixture();
    const text = display.value("estimate", { model: "legacy_psp", inputs: { commercialMode: "FIXED", selectedEffortOverride: { hours: "12", reason: "Reviewed", sourceFormula: null } }, phaseAllocation: { mode: "PERCENT", rows: [{ phase: pid(2), value: "100" }] } }, { source: "file" });
    expect(text).toContain("Model: Legacy PSP"); expect(text).toContain("PERT effort + buffer"); expect(text).toContain("Manual adjustment: 12 h; reason: Reviewed"); expect(text).toContain("Calculator version: not supplied"); expect(text).toContain("Not supplied"); expect(text).toContain("Testing: 100 %"); plain(text);
  });
  it("uses the same subject path in conflicts, origins, governance and ignored choices", () => {
    const { preview, conflict } = fixture(); preview.resolutions[conflict.id] = "LOCAL";
    const display = refreshPresentation(preview), path = "Root › Current branch › X";
    expect(display.conflictTitle(conflict)).toBe(`${path} · Title`);
    expect(display.governed(conflict.id)).toBe(`Decided by your choice for ${path}: keep or retire this branch`);
    expect(display.origin(conflict.id)).toBe(`Your choice: keep ScopeΣ · ${path}`);
    expect(display.ignored({ id: conflict.id, choice: "FILE", reason: `decided by ${conflict.id}` })).toBe(`${path}: Decided by your choice for ${path}: keep or retire this branch`);
    expect(display.command("IMPORT_PROJECT")).toBe("Import project");
  });
  it("names different warning subjects without numbering and numbers only identical subject plus text", () => {
    const { preview } = fixture();
    const a = issue("W2", sid(4), `Uses parent phase ${pid(1)}.`), b = issue("W2", sid(5), a.message), repeated = { ...a, id: `W4:scope:${sid(4)}` };
    preview.warnings = [a, b, repeated];
    const display = refreshPresentation(preview);
    expect(display.warning(a)).toBe("Work package Root › Current branch › X: Uses parent phase Design. (1 of 2)");
    expect(display.warning(b)).toBe("Work package Root › G › Y: Uses parent phase Design.");
    expect(display.warning(repeated)).toBe("Work package Root › Current branch › X: Uses parent phase Design. (2 of 2)");
  });
  it("names terminal branches, retirement summaries, phase issues and vocabulary locations", () => {
    const { display } = fixture();
    expect(display.warning(issue("W7", sid(2), "Retires 3 items. Retirement is terminal."))).toBe("Branch Root › Current branch: Retires 3 items. Retirement is terminal.");
    const summary = { ...issue("W7", "x", "Retires 3 items."), id: "W7:/summary", path: "/summary" };
    expect(display.warning(summary)).toBe("Retirement summary: Retires 3 items.");
    expect(display.error(issue("E19", pid(1), "Cannot remove this phase.", "phase"))).toBe("Phase Design: Cannot remove this phase.");
    const dimension = { ...issue("W1", "x", "Labels collide."), id: "W1:/dimensions/0/values/1", path: "/dimensions/0/values/1/key" };
    expect(display.warning(dimension)).toBe("Dimension Machine › B: Labels collide.");
  });
  it("names the work package for a scope error", () => {
    const { display } = fixture();
    expect(display.error(issue("E16", sid(4), "Check this item."))).toBe("Work package Root › Current branch › X: Check this item.");
  });
  it("translates cycle, local-move and hierarchy diagnostics without exposing UUIDs, refs or enum codes", () => {
    const { display } = fixture();
    const error = { ...issue("E22", "x", `Scope hierarchy cycle detected at ${sid(2).slice(2)}. ScopeΣ moves to review or undo: ${sid(2)}, ${sid(3)}.`), id: "E22:/candidate", path: "/candidate" };
    const text = display.error(error); expect(text).toContain("Project hierarchy: Scope hierarchy cycle detected at Root › Current branch."); expect(text).toContain("ScopeΣ moves to review or undo: Root › Current branch, Root › G."); plain(text); expect(error.message).toContain(sid(2));
    expect(display.error(issue("E22", sid(4), `WORK_PACKAGE ${sid(4)} cannot have children. A root must be a GROUP.`))).toBe("Work package Root › Current branch › X: Work package Root › Current branch › X cannot have children. A root must be a Group.");
  });
  it("keeps quoted file values exactly as typed in diagnostics", () => {
    const { display } = fixture();
    const text = display.error(issue("E4", sid(4), `Unknown tag "WORK_PACKAGE" in category "FIXED"; resource type key "${sid(9)}".`));
    expect(text).toContain('"WORK_PACKAGE"'); expect(text).toContain('"FIXED"'); expect(text).toContain(`"${sid(9)}"`);
  });
  it("labels after-totals as recalculated only for written estimates", () => {
    expect(refreshAfterTotalsNote(["RENAMED"])).toBe("stored, unchanged"); expect(refreshAfterTotalsNote(["MOVED", "TAGS"])).toBe("stored, unchanged");
    expect(refreshAfterTotalsNote(["RE_ESTIMATED"])).toBe("recalculated result"); expect(refreshAfterTotalsNote(["ESTIMATE_ADDED"])).toBe("recalculated result"); expect(refreshAfterTotalsNote(["RENAMED", "RECALCULATED"])).toBe("recalculated result");
  });
  it("names unknown-phase errors and translates allocation enum codes", () => {
    const { display } = fixture();
    const text = display.error(issue("E4", sid(4), `Unknown phase ref ${pid(99)}. PERCENT rows must total exactly 100.`));
    expect(text).toBe("Work package Root › Current branch › X: A phase allocation points to a phase that is not in this project. Percentage rows must total exactly 100."); plain(text); expect(text).not.toContain(pid(99));
    expect(display.error(issue("E4", sid(4), "Unknown phase ref missing-phase."))).not.toContain("missing-phase");
  });
  it("shares subject labels between recalculation acknowledgements and their disclosures", () => {
    const { preview } = fixture(); preview.warnings = [issue("W3", sid(4), "Accept recalculation."), issue("W3", sid(5), "Accept recalculation.")];
    const display = refreshPresentation(preview);
    for (const row of preview.warnings) { const ref = row.id.slice(9); expect(display.warning(row)).toBe(`${display.recalculationLabel(ref)}: Accept recalculation.`); }
    expect(display.recalculationLabel(sid(4))).not.toBe(display.recalculationLabel(sid(5)));
  });
  it("finds a new invalid item by its file path, even when validation cannot produce a write plan", () => {
    const { base, local, file, preview } = fixture();
    file.scope!.children!.push({ ref: "new-invalid", type: "WORK_PACKAGE", title: "New faulty work" });
    const display = refreshPresentation({ ...preview, names: refreshPresentationNames(base, local, file) });
    const row = { ...issue("E8", "x", "PERCENT rows must total exactly 100."), id: "E8:/scope/children/3/estimate", path: "/scope/children/3/estimate/phaseAllocation" };
    expect(display.error(row)).toBe("Work package Root › New faulty work: Percentage rows must total exactly 100.");
  });
  it("keeps new root-like refs separate from root-order labels and ignores inherited keys", () => {
    const { base, local, file, preview, conflict } = fixture();
    file.phases!.push({ ref: "phase-root", name: "New phase" }); file.scope!.children!.push({ ref: "scope-root", type: "GROUP", title: "New group" });
    const display = refreshPresentation({ ...preview, names: refreshPresentationNames(base, local, file) });
    expect(display.value("parent", "scope-root")).toBe("Root › New group"); expect(display.unit("resource:SW|phase-root")).toBe("Resource Software (phase New phase)");
    expect(display.subject("phase-root", undefined, "children", "phase")).toBe("Project phases"); expect(display.name("constructor")).toBe("Unknown item");
    expect(display.conflictTitle({ ...conflict, subject: { ...conflict.subject, kind: "children", ref: "phase-root", title: "phase-root" }, unit: "children" })).toBe("Project phases · Order of children");
  });
});
