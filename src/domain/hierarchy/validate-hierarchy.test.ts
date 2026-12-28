import { describe, expect, it } from "vitest";

import { validateHierarchy, type HierarchyNodeState } from "./validate-hierarchy";

const validTree: HierarchyNodeState[] = [
  { id: "root", nodeType: "GROUP", parentId: null, lifecycleState: "ACTIVE" },
  { id: "group", nodeType: "GROUP", parentId: "root", lifecycleState: "ACTIVE" },
  { id: "leaf", nodeType: "WORK_PACKAGE", parentId: "group", lifecycleState: "ACTIVE" },
];

describe("validateHierarchy", () => {
  it.each([{ nodes: [] }, { nodes: validTree.map(node => ({ ...node, lifecycleState: "RETIRED" as const })) }])("accepts an empty or retired-only hierarchy", ({ nodes }) => {
    expect(() => validateHierarchy(nodes)).not.toThrow();
  });

  it.each([
    ["DUPLICATE_ID", [...validTree, validTree[1]!]],
    ["MULTIPLE_ROOTS", [...validTree, { ...validTree[0]!, id: "second" }]],
    ["ROOT_NOT_GROUP", [{ ...validTree[2]!, parentId: null }]],
    ["PARENT_NOT_FOUND", [{ ...validTree[2]!, parentId: "foreign" }]],
  ] as const)("rejects %s with its domain code", (code, nodes) => {
    expect(() => validateHierarchy(nodes)).toThrow(expect.objectContaining({ name: "HierarchyValidationError", code }));
  });

  it("allows a retired subtree beside an active root without mutating child-first input", () => {
    const nodes: HierarchyNodeState[] = [
      { id: "old-leaf", nodeType: "WORK_PACKAGE", parentId: "old-root", lifecycleState: "RETIRED" },
      { id: "old-root", nodeType: "GROUP", parentId: null, lifecycleState: "RETIRED" },
      ...[...validTree].reverse(),
    ];
    const before = structuredClone(nodes);
    expect(() => validateHierarchy(nodes)).not.toThrow();
    expect(nodes).toEqual(before);
  });

  it("rejects cycles", () => {
    expect(() =>
      validateHierarchy([
        { id: "a", nodeType: "GROUP", parentId: "b", lifecycleState: "ACTIVE" },
        { id: "b", nodeType: "GROUP", parentId: "a", lifecycleState: "ACTIVE" },
      ]),
    ).toThrow(/cycle/i);
  });

  it("rejects children below work packages", () => {
    expect(() =>
      validateHierarchy([
        ...validTree,
        { id: "child", nodeType: "WORK_PACKAGE", parentId: "leaf", lifecycleState: "ACTIVE" },
      ]),
    ).toThrow(/cannot have children/i);
  });

  it("rejects an active item below a retired parent", () => {
    expect(() =>
      validateHierarchy([
        { id: "root", nodeType: "GROUP", parentId: null, lifecycleState: "RETIRED" },
        { id: "leaf", nodeType: "WORK_PACKAGE", parentId: "root", lifecycleState: "ACTIVE" },
      ]),
    ).toThrow(/cannot be below retired/i);
  });
});
