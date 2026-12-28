import { describe, expect, it } from "vitest";
import type { TransferGroup } from "@/contracts/project-transfer";
import { transferDepartmentName, transferDepartments } from "./departments";

const scope = { type: "GROUP", ref: "root", title: "Root", discipline: "Group text", children: [
  { type: "WORK_PACKAGE", ref: "a", title: "A", discipline: " Software " },
  { type: "WORK_PACKAGE", ref: "b", title: "B", discipline: "software" },
  { type: "WORK_PACKAGE", ref: "c", title: "C", discipline: "Software" },
  { type: "WORK_PACKAGE", ref: "d", title: "D" },
] } as unknown as TransferGroup;

describe("D-208 transfer departments", () => {
  it("derives one entry per distinct trimmed work-package value from older files, never merging case variants", () => {
    expect(transferDepartments({ scope })).toEqual([{ name: "Software", retired: false }, { name: "software", retired: false }]);
  });
  it("uses the listed departments of a 1.6 file", () => {
    expect(transferDepartments({ scope, departments: [{ name: "Testing" }, { name: "Old", retired: true }] }))
      .toEqual([{ name: "Testing", retired: false }, { name: "Old", retired: true }]);
  });
  it("names a department only for work packages", () => {
    expect(transferDepartmentName({ type: "WORK_PACKAGE", discipline: "  Testing " })).toBe("Testing");
    expect(transferDepartmentName({ type: "WORK_PACKAGE", discipline: " " })).toBeNull();
    expect(transferDepartmentName({ type: "GROUP", discipline: "Testing" })).toBeNull();
  });
});
