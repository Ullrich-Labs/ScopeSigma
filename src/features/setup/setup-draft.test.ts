import { describe, expect, it } from "vitest";
import { removeStaged } from "./setup-draft";

describe("removeStaged", () => {
  const draft = {
    tags: [{ category: "FEATURE", name: "A" }],
    dimensions: [{ key: "machine", name: "Machine", isMultiValue: false }, { key: "area", name: "Area", isMultiValue: false }, { key: "line", name: "Line", isMultiValue: true }],
    dimensionValues: [
      { newDimensionIndex: 0, key: "M1", label: "M1" }, { newDimensionIndex: 1, key: "A1", label: "A1" },
      { newDimensionIndex: 2, key: "L1", label: "L1" }, { dimensionId: "01a19138-0000-7000-8000-000000000000", key: "X", label: "X" },
    ],
    resourceTypes: [], departments: [],
  };
  it("drops values of a removed staged dimension and keeps later values with their owners", () => {
    const next = removeStaged(draft, "dimensions", 1);
    expect(next.dimensions.map(row => row.key)).toEqual(["machine", "line"]);
    expect(next.dimensionValues).toEqual([
      { newDimensionIndex: 0, key: "M1", label: "M1" }, { newDimensionIndex: 1, key: "L1", label: "L1" },
      { dimensionId: "01a19138-0000-7000-8000-000000000000", key: "X", label: "X" },
    ]);
    for (const value of next.dimensionValues) if (value.newDimensionIndex !== undefined) expect(next.dimensions[value.newDimensionIndex]!.name[0]).toBe(value.key[0]);
  });
  it("removes other rows without touching dimension references", () => {
    expect(removeStaged(draft, "tags", 0)).toEqual({ ...draft, tags: [] });
    expect(removeStaged(draft, "dimensionValues", 0).dimensionValues).toEqual(draft.dimensionValues.slice(1));
  });
});
