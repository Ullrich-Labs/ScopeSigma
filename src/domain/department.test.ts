import { describe, expect, it } from "vitest";
import { convertedDepartmentIndex, legacyDisciplineKey, resolveDepartmentId } from "./department";

describe("D-208 Department/Expertise resolution", () => {
  const index = convertedDepartmentIndex([
    { id: "d-sw", convertedFrom: "Software" }, { id: "d-sw-lower", convertedFrom: "software" }, { id: "d-new", convertedFrom: null },
  ]);
  it("indexes only converted entries, keeping case variants apart", () => {
    expect([...index]).toEqual([["Software", "d-sw"], ["software", "d-sw-lower"]]);
  });
  it("prefers the stored id, else resolves legacy text by exact trimmed value", () => {
    expect(resolveDepartmentId({ nodeType: "WORK_PACKAGE", departmentId: "d-new", discipline: "Software" }, index)).toBe("d-new");
    expect(resolveDepartmentId({ nodeType: "WORK_PACKAGE", departmentId: null, discipline: "  Software " }, index)).toBe("d-sw");
    expect(resolveDepartmentId({ nodeType: "WORK_PACKAGE", departmentId: null, discipline: "software" }, index)).toBe("d-sw-lower");
    expect(resolveDepartmentId({ nodeType: "WORK_PACKAGE", departmentId: null, discipline: "SOFTWARE" }, index)).toBeNull();
    expect(resolveDepartmentId({ nodeType: "WORK_PACKAGE", departmentId: null, discipline: "   " }, index)).toBeNull();
  });
  it("gives groups no department", () => {
    expect(resolveDepartmentId({ nodeType: "GROUP", departmentId: null, discipline: "Software" }, index)).toBeNull();
  });
});

describe("D-208 legacy discipline key matches migration 0032 btrim", () => {
  it("strips spaces only, never tabs, line breaks or no-break spaces", () => {
    expect(legacyDisciplineKey("  Software  ")).toBe("Software");
    expect(legacyDisciplineKey(" Software\t")).toBe("Software\t");
    expect(legacyDisciplineKey("Software\n")).toBe("Software\n");
    expect(legacyDisciplineKey("Software  ")).toBe("Software ");
    expect(legacyDisciplineKey("   ")).toBeNull();
    expect(legacyDisciplineKey(null)).toBeNull();
  });
});
