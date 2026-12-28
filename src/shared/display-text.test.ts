import { describe, expect, it } from "vitest";
import { plainLabel } from "./plain-language";
import { countLabel, uniqueLabels } from "./display-text";

describe("count labels", () => {
  it.each([
    [0, "change", "changes", "0 changes"],
    [1, "change", "changes", "1 change"],
    [2, "change", "changes", "2 changes"],
  ] as const)("labels %i with singular %s or plural %s", (count, singular, plural, expected) => {
    expect(countLabel(count, singular, plural)).toBe(expected);
  });
});

describe("unique display labels", () => {
  it("deduplicates after mapping codes, preserving first occurrence and raw codes", () => {
    const codes = ["COMPONENT_REMOVED", "MODEL_CHANGE", "COMPONENT_ADDED", "COMPONENT_VALUE_CHANGED"] as const;
    expect(uniqueLabels(codes.map(plainLabel))).toEqual(["Estimate breakdown changed", "Updated calculation method"]);
    expect(codes).toEqual(["COMPONENT_REMOVED", "MODEL_CHANGE", "COMPONENT_ADDED", "COMPONENT_VALUE_CHANGED"]);
  });

  it("keeps distinct labels and an empty collection intact", () => {
    expect(uniqueLabels([])).toEqual([]);
    expect(uniqueLabels(["Renamed", "Moved", "Renamed", "moved"])).toEqual(["Renamed", "Moved", "moved"]);
  });
});
