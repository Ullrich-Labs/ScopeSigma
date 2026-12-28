import { describe, expect, it } from "vitest";
import { effectiveEpicGroups, exportGroupIndex, outermostExportGroups, tickedInside } from "./export-group-ticks";

// Packaging > Sealing > Glue unit, and Palletising beside it (the order of the export dialog's tree).
const groups = [
  { id: "packaging", parentId: "root", title: "Packaging" },
  { id: "sealing", parentId: "packaging", title: "Sealing" },
  { id: "glue", parentId: "sealing", title: "Glue unit" },
  { id: "palletising", parentId: "root", title: "Palletising" },
];
const index = exportGroupIndex(groups);

describe("Export and Epic ticks of the export dialogs (#1040)", () => {
  it("sends only the outermost Export ticks: a group inside a ticked group is already included", () => {
    expect(outermostExportGroups(index, new Set(["glue", "packaging", "palletising"]))).toEqual(["packaging", "palletising"]);
    expect(index.includedBy("glue", new Set(["packaging"]))).toBe("packaging");
    expect(index.includedBy("packaging", new Set(["packaging"]))).toBeNull();
  });

  it("starts each outermost exported group as an Epic group, as the export did before the Epic tick", () => {
    expect(effectiveEpicGroups(index, new Set(["packaging", "glue"]), new Map())).toEqual(["packaging"]);
  });

  it("keeps the person's own Epic choices over that default, in tree order", () => {
    const choices = new Map([["packaging", false], ["sealing", true], ["palletising", true]]);
    expect(effectiveEpicGroups(index, new Set(["packaging"]), choices)).toEqual(["sealing", "palletising"]);
  });

  it("counts the ticked groups inside a collapsed group", () => {
    expect(tickedInside(index, "packaging", new Set(["glue"]), new Set(["sealing"]))).toBe(2);
    expect(tickedInside(index, "packaging", new Set(), new Set())).toBe(0);
    expect(tickedInside(index, "palletising", new Set(["packaging"]), new Set(["packaging"]))).toBe(0);
  });
});
