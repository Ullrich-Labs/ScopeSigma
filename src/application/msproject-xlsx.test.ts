import { describe, expect, it } from "vitest";
import { excelDateSerial, MS_PROJECT_HEADERS, renderMsProjectXlsx } from "./msproject-xlsx";
import type { MsProjectRow } from "@/domain/msproject-export/msproject-export";
import { readXlsxParts } from "@/application/xlsx-parts-fixture";

const row = (overrides: Partial<MsProjectRow>): MsProjectRow => ({
  id: "0190f3c4-0000-7000-8000-000000000001", kind: "WORK_PACKAGE", outlineLevel: 2, name: "Task", code: "1.1", department: "Mechanical",
  contractType: "FIXED_PRICE", phase: "Design, Build", workHours: "12.25", start: "2027-01-04", finish: "2027-06-30", actualWorkHours: "3.5",
  percentComplete: "40", status: "Active", ...overrides,
});

describe("renderMsProjectXlsx (D-215 / ADR-113)", () => {
  it("writes one Tasks sheet with MS Project field headers, typed cells and a frozen, filterable header", () => {
    const files = readXlsxParts(renderMsProjectXlsx([
      row({ id: "0190f3c4-0000-7000-8000-0000000000aa", kind: "GROUP", outlineLevel: 1, name: "Group <A> & co", code: "1", department: null, contractType: null, phase: null,
        workHours: null, start: null, finish: null, actualWorkHours: null, percentComplete: null }),
      row({}),
      row({ id: "0190f3c4-0000-7000-8000-0000000000bb", name: "=cmd|' /C calc'!A0", contractType: null, start: null, finish: null, status: "Removed in Product" }),
    ]));
    expect([...files.keys()]).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml"]);
    expect(files.get("xl/workbook.xml")).toContain('<sheet name="Tasks"');
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    for (const header of MS_PROJECT_HEADERS) expect(sheet).toContain(`<t xml:space="preserve">${header.replace("&", "&amp;")}</t>`);
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('<autoFilter ref="A1:M4"/>');
    // Group row: escaped name, outline level as a number, blank work-package facts.
    expect(sheet).toContain('<c r="A2" s="5"><v>1</v></c>');
    expect(sheet).toContain("Group &lt;A&gt; &amp; co");
    expect(sheet).toMatch(/<c r="G2" s="4"\/>/);
    // Work package: decimal hours, Excel date serials, percent, label of the contract type, id and status as text.
    expect(sheet).toContain('<c r="G3" s="4"><v>12.25</v></c>');
    expect(sheet).toContain(`<c r="H3" s="3"><v>${excelDateSerial("2027-01-04")}</v></c>`);
    expect(sheet).toContain('<c r="J3" s="4"><v>3.5</v></c>');
    expect(sheet).toContain('<c r="K3" s="4"><v>40</v></c>');
    expect(sheet).toContain("Fixed price");
    expect(sheet).toContain("0190f3c4-0000-7000-8000-000000000001");
    // Text cells are inline strings, never formulas; unset contract type reads "Not set".
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain("Not set");
    expect(sheet).toContain("Removed in Product");
  });

  it("converts ISO dates to Excel serials", () => {
    expect(excelDateSerial("1900-03-01")).toBe("61");
    expect(excelDateSerial("2027-01-04")).toBe("46391");
    expect(() => excelDateSerial("04.01.2027")).toThrow(RangeError);
  });
});
