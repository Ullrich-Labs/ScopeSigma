import { describe, expect, it } from "vitest";
import { mergeOrder, orderConflict, reordered, storedOrderKeys } from "./order";
describe("refresh sibling order", () => {
  it("detects file-only and local-only order and ignores missing members", () => {
    expect(reordered(["A", "B", "C"], ["B", "A", "new"])).toBe(true);
    expect(reordered(["A", "B", "C"], ["A", "new", "C"])).toBe(false);
    expect(orderConflict(["A", "B", "C"], ["B", "A", "C"], ["A", "C", "B"])).toBe(true);
    expect(orderConflict(["A", "B"], ["B", "A"], ["B", "A"])).toBe(false);
  });
  it("conflicts on post-base placement and inserts other-side members after their predecessors", () => {
    expect(orderConflict(["A", "B"], ["A", "N", "B"], ["A", "B", "N"])).toBe(true);
    expect(mergeOrder(["B", "A"], ["A", "new1", "new2", "B"], ["A", "B", "new1", "new2"])).toEqual(["B", "A", "new1", "new2"]);
    expect(mergeOrder(["B"], ["new", "B"], ["new", "B"])).toEqual(["new", "B"]);
  });
  it.each([
    [["A", "B"], ["A", "B"], [["A", 10], ["B", 10]], [["A", 10], ["B", 10]]],
    [["A", "B"], ["B", "A"], [["A", 0], ["B", 10]], [["B", 0], ["A", 1]]],
    [["A", "B"], ["A", "N", "B"], [["A", 0], ["B", 10]], [["A", 0], ["B", 10], ["N", 5]]],
    [[], ["N"], [], [["N", 0]]],
    [["A", "B"], ["A", "N", "B"], [["A", 0], ["B", 1]], [["A", 0], ["N", 1], ["B", 2]]],
    [["A"], ["A", "N"], [["A", 2147483647]], [["A", 0], ["N", 1]]],
    [["A"], ["N", "A"], [["A", 10]], [["A", 10], ["N", 9]]],
  ] as [string[], string[], [string, number][], [string, number][]][]) ("assigns exact integer keys %#", (local, candidate, keys, expected) => {
    expect(storedOrderKeys(local, candidate, new Map(keys))).toEqual(new Map(expected));
  });
});
