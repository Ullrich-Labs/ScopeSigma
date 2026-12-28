import { describe, expect, it } from "vitest";
import { indexChildren, subtreeIds } from "./tree-traversal";

type Row = { id: string; parent: string | null };
const index = (rows: readonly Row[]) => indexChildren(rows, row => row.parent);

describe("editing subtree traversal", () => {
  it("excludes the edited identity and all descendants in arbitrary snapshot order", () => {
    const rows = [
      { id: "grandchild", parent: "child" }, { id: "sibling", parent: "root" },
      { id: "child", parent: "edited" }, { id: "edited", parent: "root" },
      { id: "root", parent: null }, { id: "orphan", parent: "missing" },
    ];
    const excluded = subtreeIds(index(rows), "edited");
    expect([...excluded].sort()).toEqual(["child", "edited", "grandchild"]);
    expect(rows.filter(row => !excluded.has(row.id)).map(row => row.id)).toEqual(["sibling", "root", "orphan"]);
  });

  it("terminates on self cycles, reachable cycles and unrelated cycles", () => {
    const children = index([
      { id: "a", parent: "c" }, { id: "b", parent: "a" }, { id: "c", parent: "b" },
      { id: "child", parent: "b" }, { id: "self", parent: "self" },
      { id: "x", parent: "y" }, { id: "y", parent: "x" },
    ]);
    expect([...subtreeIds(children, "a")].sort()).toEqual(["a", "b", "c", "child"]);
    expect([...subtreeIds(children, "self")]).toEqual(["self"]);
  });

  it("does not exclude parents for creation and retains a missing edited identity", () => {
    const children = index([{ id: "child", parent: "missing" }]);
    expect(subtreeIds(children).size).toBe(0);
    expect([...subtreeIds(children, "missing")]).toEqual(["missing", "child"]);
  });

  it("rebuilds exclusions after a snapshot moves children into and out of the subtree", () => {
    const original = Object.freeze([
      Object.freeze({ id: "edited", parent: "root" }), Object.freeze({ id: "root", parent: null }),
      Object.freeze({ id: "leaving", parent: "edited" }), Object.freeze({ id: "joining", parent: "root" }),
      Object.freeze({ id: "joining-child", parent: "joining" }),
    ]);
    const originalIndex = index(original);
    const fresh = original.map(row => ({ ...row, parent: row.id === "leaving" ? "root" : row.id === "joining" ? "edited" : row.parent }));
    expect([...subtreeIds(index(fresh), "edited")].sort()).toEqual(["edited", "joining", "joining-child"]);
    expect([...subtreeIds(originalIndex, "edited")].sort()).toEqual(["edited", "leaving"]);
    expect(original[2]!.parent).toBe("edited");
  });

  it("uses only current phase edges, excluding misleading pinned historical ancestry", () => {
    const phases = [
      { id: "edited", parent: "root", isCurrent: true }, { id: "root", parent: null, isCurrent: true },
      { id: "edited", parent: "sibling", isCurrent: false },
      { id: "sibling", parent: "edited", isCurrent: false }, { id: "sibling", parent: "root", isCurrent: true },
      { id: "child", parent: "edited", isCurrent: true },
    ];
    const current = phases.filter(row => row.isCurrent);
    const excluded = subtreeIds(index(current), "edited");
    expect(current.filter(row => !excluded.has(row.id)).map(row => row.id)).toEqual(["root", "sibling"]);
  });

  it("indexes 3,000 reverse-ordered nodes once and looks up only the reachable subtree", () => {
    const rows = Array.from({ length: 3000 }, (_, i) => ({ id: String(i), parent: i ? String(i - 1) : null })).reverse();
    let parentReads = 0;
    const children = indexChildren(rows, row => { parentReads++; return row.parent; });
    expect(parentReads).toBe(3000);
    let childReads = 0;
    const counted = new Map(children);
    const get = counted.get.bind(counted);
    counted.get = id => { childReads++; return get(id); };
    expect(subtreeIds(counted, "0").size).toBe(3000);
    expect(childReads).toBe(3000);
    childReads = 0;
    expect([...subtreeIds(counted, "2999")]).toEqual(["2999"]);
    expect(childReads).toBe(1);
    expect(parentReads).toBe(3000);
  });

  it("deduplicates malformed repeated edges without revisiting descendants", () => {
    const children = index([{ id: "child", parent: "root" }, { id: "child", parent: "root" }, { id: "leaf", parent: "child" }]);
    expect([...subtreeIds(children, "root")].sort()).toEqual(["child", "leaf", "root"]);
  });
});
