import { describe, expect, it } from "vitest";
import { planCopy, planVocabularyMappings, type CopyItem } from "./plan";

const group: CopyItem = { id: "root", revisionId: "r0", parentId: null, nodeType: "GROUP", lifecycleState: "ACTIVE", sortOrder: 0, title: "Scope" };
const workPackage: CopyItem = { ...group, id: "wp", revisionId: "r1", parentId: "root", nodeType: "WORK_PACKAGE", title: "Build" };

describe("copy vocabulary mappings", () => {
  it("matches a unique Unicode-normalised name and requires a choice for ambiguous names", () => {
    const source = [{ id: "phase-1", name: "  Café  " }, { id: "phase-2", name: "Build" }];
    const target = [
      { id: "a", name: "CAFE\u0301" },
      { id: "b", name: "BUILD" },
      { id: "c", name: "Build" },
    ];
    expect(planVocabularyMappings(source, target, {})).toEqual([
      { source: source[0], outcome: "matched", targetId: "a" },
      { source: source[1], outcome: "ambiguous" },
    ]);
    expect(planVocabularyMappings(source, target, { "phase-2": null })[1]?.outcome).toBe("invalid");
    expect(planVocabularyMappings(source, target, { "phase-2": "c" })[1]).toMatchObject({ outcome: "mapped", targetId: "c" });
  });

  it("counts acknowledged drops and excludes retired branches", () => {
    const retired = { ...group, id: "retired", parentId: "root", lifecycleState: "RETIRED" as const };
    const hidden = { ...workPackage, id: "child", parentId: "retired" };
    const allocation = { allocationTargetKey: "direct_hours/direct_effort", phaseId: "phase", basisType: "HOURS" as const, basisValue: "11.25", resolvedHours: "11.25", sortOrder: 0 };
    const input = {
      items: [
        group, retired, hidden,
        { ...workPackage, allocations: [allocation], requiredAllocationKeys: [allocation.allocationTargetKey], resources: [{ resourceTypeId: "type", phaseId: "phase", sortOrder: 0, assignmentUnits: "0.2" }] },
      ],
      sourceItemId: group.id, targetParentId: null, appendSortOrder: 12,
      sourcePhases: [{ id: "phase", name: "Delivery" }], sourceResourceTypes: [{ id: "type", name: "PLC" }],
      targetPhases: [], targetResourceTypes: [],
      phaseChoices: { phase: null }, resourceChoices: { type: null },
    };
    const result = planCopy(input);
    expect(result.items.map(item => [item.id, item.parentId, item.sortOrder])).toEqual([["root", null, 12], ["wp", "root", 0]]);
    expect(result.items[1]).toMatchObject({ allocations: [], resources: [] });
    expect(result.warnings.map(warning => warning.message)).toEqual([
      "Dropping phases removes 1 allocation row (11.25 h) from 1 estimate and 0 resource assignments.",
      "1 copied estimate needs its required allocation hours restored before the next baseline.",
      "Dropping resource types removes 1 resource assignment.",
    ]);
    expect(result.errors).toEqual([]);
    expect(planCopy({ ...input, sourceItemId: workPackage.id }).errors.map(error => error.rule)).toContain("E_COPY_PARENT");
  });

  it("maps departments by name, asks on ambiguity and warns when a department is dropped (D-208)", () => {
    const input = {
      items: [group, { ...workPackage, departmentId: "dep-sw" }, { ...workPackage, id: "wp2", revisionId: "r2", departmentId: "dep-pm" }],
      sourceItemId: group.id, targetParentId: null, appendSortOrder: 0,
      sourcePhases: [], sourceResourceTypes: [], targetPhases: [], targetResourceTypes: [], phaseChoices: {}, resourceChoices: {},
      sourceDepartments: [{ id: "dep-sw", name: "Software" }, { id: "dep-pm", name: "Project Management" }, { id: "dep-unused", name: "Testing" }],
      targetDepartments: [{ id: "t-sw", name: "SOFTWARE" }, { id: "t-pm-a", name: "Project management" }, { id: "t-pm-b", name: "Project Management" }],
    };
    const ambiguous = planCopy(input);
    expect(ambiguous.departmentMappings.map(row => [row.source.id, row.outcome])).toEqual([["dep-sw", "matched"], ["dep-pm", "ambiguous"]]);
    expect(ambiguous.unresolved).toBe(true);
    const mapped = planCopy({ ...input, departmentChoices: { "dep-pm": "t-pm-b" } });
    expect(mapped.unresolved).toBe(false);
    expect(mapped.items.map(item => [item.id, item.departmentId ?? null])).toEqual([["root", null], ["wp", "t-sw"], ["wp2", "t-pm-b"]]);
    const added = planCopy({ ...input, targetDepartments: [{ id: "t-sw", name: "SOFTWARE" }] });
    expect(added.unresolved).toBe(false);
    expect(added.departmentMappings.find(row => row.source.id === "dep-pm")?.outcome).toBe("added");
    expect(added.items.find(item => item.id === "wp2")).toMatchObject({ departmentId: null, newDepartmentSourceId: "dep-pm" });
    const dropped = planCopy({ ...input, targetDepartments: [{ id: "t-sw", name: "SOFTWARE" }], departmentChoices: { "dep-pm": null } });
    expect(dropped.departmentMappings.find(row => row.source.id === "dep-pm")?.outcome).toBe("dropped");
    expect(dropped.items.find(item => item.id === "wp2")?.departmentId ?? null).toBeNull();
    expect(dropped.warnings.map(row => row.rule)).toContain("W_COPY_DEPARTMENTS");
    expect(planCopy({ ...input, departmentChoices: { "dep-unused": null } }).errors.map(row => row.rule)).toContain("E_COPY_MAPPING");
  });
  it("never adds a department whose name a retired, case or spacing variant already holds (D-208, ADR-109 §1)", () => {
    const input = {
      items: [group, { ...workPackage, departmentId: "dep-sw" }, { ...workPackage, id: "wp2", revisionId: "r2", departmentId: "dep-sw2" }],
      sourceItemId: group.id, targetParentId: null, appendSortOrder: 0,
      sourcePhases: [], sourceResourceTypes: [], targetPhases: [], targetResourceTypes: [], phaseChoices: {}, resourceChoices: {},
      sourceDepartments: [{ id: "dep-sw", name: "Software" }, { id: "dep-sw2", name: "software" }],
      targetDepartments: [{ id: "t-eng", name: "Engineering" }],
    };
    // Two source case variants: the first is added, the second must be mapped or dropped.
    const variants = planCopy(input);
    expect(variants.departmentMappings.map(row => [row.source.id, row.outcome])).toEqual([["dep-sw", "added"], ["dep-sw2", "unmatched"]]);
    expect(variants.unresolved).toBe(true);
    const variantsDropped = planCopy({ ...input, departmentChoices: { "dep-sw2": null } });
    expect(variantsDropped.unresolved).toBe(false);
    expect(variantsDropped.departmentMappings.map(row => row.outcome)).toEqual(["added", "dropped"]);

    // A retired target entry (not offered as a choice) still blocks the name, also with other spacing.
    const retired = planCopy({ ...input, sourceDepartments: [{ id: "dep-sw", name: "Software" }, { id: "dep-sw2", name: " Soft  ware " }],
      targetDepartmentNames: ["Engineering", "SOFTWARE", "Soft ware"] });
    expect(retired.departmentMappings.map(row => row.outcome)).toEqual(["unmatched", "unmatched"]);
    expect(retired.unresolved).toBe(true);
    const mapped = planCopy({ ...input, targetDepartmentNames: ["Engineering", "Software"], departmentChoices: { "dep-sw": "t-eng", "dep-sw2": null } });
    expect(mapped.unresolved).toBe(false);
    expect(mapped.items.map(item => [item.id, item.departmentId ?? null, item.newDepartmentSourceId ?? null])).toEqual([["root", null, null], ["wp", "t-eng", null], ["wp2", null, null]]);
  });
});
