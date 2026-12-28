import { crc32, inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decimal, ExactDecimal } from "@/domain/decimal";
import {
  buildStaffingMatrix,
  NO_DEPARTMENT_LABEL,
  type StaffingMatrix,
  type StaffingMatrixInput,
} from "@/domain/staffing/staffing-matrix";
import { formatExactHours } from "@/domain/workspace/project-view";
import { displayFte } from "@/features/staffing/staffing-query";
import { renderStaffingXlsx } from "./staffing-xlsx";

type WorkPackage = StaffingMatrixInput["workPackages"][number];

const wp = (
  id: string,
  departmentId: string | null,
  expected: string | null,
  allocations: Array<[string, string, ("EXPECTED" | "CONTINGENCY")?]>,
  extra: Partial<WorkPackage> = {},
): WorkPackage => ({
  id,
  code: id.toUpperCase(),
  title: `Work ${id}`,
  departmentId,
  retired: false,
  expectedEffortHours: expected,
  allocations: allocations.map(([phaseId, hours, metric]) => ({ phaseId, hours, metric: metric ?? "EXPECTED" })),
  ...extra,
});

const basePhases: StaffingMatrixInput["phases"] = [
  { id: "0190f3c4-0000-7000-8000-000000000101", name: "Design", code: "P1", startDate: "2026-01-05", finishDate: "2026-01-16" }, // 10 working days
  { id: "0190f3c4-0000-7000-8000-000000000102", name: "Build", code: "P2", startDate: "2026-01-19", finishDate: "2026-02-13" }, // 20 working days
  { id: "0190f3c4-0000-7000-8000-000000000103", name: "Commissioning", code: null, startDate: null, finishDate: null }, // no FTE
];

const baseDepartments: StaffingMatrixInput["departments"] = [
  { id: "0190f3c4-0000-7000-8000-000000000201", name: "Mechanical", retired: false },
  { id: "0190f3c4-0000-7000-8000-000000000202", name: "Software", retired: false },
  { id: "0190f3c4-0000-7000-8000-000000000203", name: "Legacy Controls", retired: true },
];

const [designId, buildId, commId] = basePhases.map(phase => phase.id) as [string, string, string];
const [mechId, swId, legacyId] = baseDepartments.map(dept => dept.id) as [string, string, string];

function unzip(bytes: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  const end = bytes.length - 22;
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  let directory = bytes.readUInt32LE(end + 16);
  const count = bytes.readUInt16LE(end + 10);
  expect(count).toBe(bytes.readUInt16LE(end + 8));
  for (let index = 0; index < count; index++) {
    expect(bytes.readUInt32LE(directory)).toBe(0x02014b50);
    const size = bytes.readUInt32LE(directory + 20);
    const length = bytes.readUInt32LE(directory + 24);
    const offset = bytes.readUInt32LE(directory + 42);
    const nameLength = bytes.readUInt16LE(directory + 28);
    const name = bytes.subarray(directory + 46, directory + 46 + nameLength).toString();
    expect(bytes.readUInt32LE(offset)).toBe(0x04034b50);
    expect(bytes.readUInt16LE(offset + 8)).toBe(8);
    expect(bytes.readUInt16LE(offset + 18)).toBe(size);
    expect(bytes.readUInt16LE(offset + 22)).toBe(length);
    const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28);
    const output = inflateRawSync(bytes.subarray(start, start + size));
    expect(output.length).toBe(length);
    expect(crc32(output)).toBe(bytes.readUInt32LE(offset + 14));
    expect(crc32(output)).toBe(bytes.readUInt32LE(directory + 16));
    files.set(name, output.toString("utf8"));
    directory += 46 + nameLength + bytes.readUInt16LE(directory + 30) + bytes.readUInt16LE(directory + 32);
  }
  expect(directory).toBe(end);
  return files;
}

interface ParsedCell {
  ref: string;
  style: number;
  kind: "number" | "text" | "blank";
  value: number | string | null;
  numFmt: string | null;
  formula?: string;
  cached?: string;
  bold: boolean;
  fill: string | null;
}

function unescapeXml(text: string): string {
  return text
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function parseWorkbook(bytes: Buffer, sheetNumber = 1) {
  const files = unzip(bytes);
  const workbookXml = files.get("xl/workbook.xml")!;
  const stylesXml = files.get("xl/styles.xml")!;
  const sheetXml = files.get(`xl/worksheets/sheet${sheetNumber}.xml`);
  if (!sheetXml) throw new Error(`Missing workbook sheet ${sheetNumber}`);

  const numFmts = new Map([...stylesXml.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]+)"\/>/g)].map(m => [m[1]!, m[2]!]));
  const fonts = [...stylesXml.match(/<fonts[^>]*>(.*?)<\/fonts>/s)![1]!.matchAll(/<font>(.*?)<\/font>/gs)].map(m => m[1]!.includes("<b/>"));
  const fills = [...(stylesXml.match(/<fills[^>]*>(.*?)<\/fills>/s)?.[1] ?? "").matchAll(/<fill>(.*?)<\/fill>/gs)]
    .map(match => match[1]!.match(/<fgColor rgb="([^"]+)"/)?.[1] ?? null);
  const xfs = [...stylesXml.match(/<cellXfs[^>]*>(.*?)<\/cellXfs>/s)![1]!.matchAll(/<xf\b([^>]*?)(?:\/>|>.*?<\/xf>)/gs)].map(m => {
    const attrs = m[1]!;
    const numFmtId = attrs.match(/numFmtId="(\d+)"/)![1]!;
    const fontId = Number(attrs.match(/fontId="(\d+)"/)![1]!);
    const fillId = Number(attrs.match(/fillId="(\d+)"/)![1]!);
    return { numFmt: numFmts.get(numFmtId) ?? null, bold: fonts[fontId] ?? false, fill: fills[fillId] ?? null };
  });

  const cells = new Map<string, ParsedCell>();
  for (const match of sheetXml.matchAll(/<c r="([A-Z]+\d+)" s="(\d+)"(?: t="([^"]+)")?(?:\/>|>(.*?)<\/c>)/gs)) {
    const [, ref, styleText, type, body] = match;
    const style = Number(styleText);
    const xf = xfs[style]!;
    if (body === undefined) {
      cells.set(ref!, { ref: ref!, style, kind: "blank", value: null, ...xf });
    } else if (type === "inlineStr") {
      const text = unescapeXml(body.match(/<t[^>]*>(.*?)<\/t>/s)?.[1] ?? "");
      cells.set(ref!, { ref: ref!, style, kind: "text", value: text, ...xf });
    } else {
      const raw = body.match(/<v>([^<]+)<\/v>/)?.[1] ?? "";
      const formula = body.match(/<f>(.*?)<\/f>/s)?.[1];
      cells.set(ref!, { ref: ref!, style, kind: type === "str" ? "text" : "number",
        value: type === "str" ? unescapeXml(raw) : Number(raw),
        ...(formula === undefined ? {} : { formula: unescapeXml(formula), cached: raw }), ...xf });
    }
  }

  const merges = [...sheetXml.matchAll(/<mergeCell ref="([^"]+)"\/>/g)].map(m => m[1]!);
  const widths = [...sheetXml.matchAll(/<col min="\d+" max="\d+" width="([\d.]+)" customWidth="1"\/>/g)].map(m => Number(m[1]));
  const pane = sheetXml.match(/<pane\b([^>]+)\/>/)?.[1] ?? "";
  return { files, workbookXml, stylesXml, sheetXml, cells, merges, widths, pane };
}

function topLevelElements(xml: string): string[] {
  const elements: string[] = [];
  let depth = 0;
  for (const match of xml.matchAll(/<(\/?)([A-Za-z][\w:]*)\b[^>]*>/g)) {
    if (match[1]) depth--;
    else {
      if (depth === 1) elements.push(match[2]!);
      if (!match[0].endsWith("/>")) depth++;
    }
  }
  expect(depth).toBe(0);
  return elements;
}

function colRef(index: number): string {
  let result = "";
  for (let value = index + 1; value; value = Math.floor((value - 1) / 26)) result = String.fromCharCode(65 + (value - 1) % 26) + result;
  return result;
}

describe("Staffing Excel export", () => {
  const exportedAt = "2026-12-03T14:25:09Z";

  function sampleMatrix(withUnallocated: boolean, rate = "7.1"): StaffingMatrix {
    return buildStaffingMatrix({
      productiveHoursPerDay: rate,
      departments: baseDepartments,
      phases: basePhases,
      workPackages: [
        wp("0190f3c4-0000-7000-8000-000000000301", mechId, "142", [[designId, "106.5"], [buildId, "35.5"]]),
        wp("0190f3c4-0000-7000-8000-000000000302", swId, withUnallocated ? "314" : "284", [[buildId, "284"]]),
        wp("0190f3c4-0000-7000-8000-000000000303", legacyId, "50", [[commId, "50"]]),
        wp("0190f3c4-0000-7000-8000-000000000304", null, "17.75", [[designId, "17.75"]]),
      ],
    });
  }

  it("reads back live formulas and exact cached domain results on both sheets", () => {
    const matrix = sampleMatrix(true, "7.03");
    const bytes = renderStaffingXlsx({ project: { code: "LIVE", name: "Formulas" }, exportedAt, matrix });
    const staffing = parseWorkbook(bytes);
    const data = parseWorkbook(bytes, 2);
    const assertFormula = (sheet: typeof staffing, ref: string, formula: string, result: string) => {
      expect(sheet.cells.get(ref), ref).toMatchObject({ formula, cached: result === "—" ? result : decimal(result).toFixed() });
    };
    expect(staffing.workbookXml).toContain('<definedName name="ProductiveHoursPerDay">Staffing!$B$3</definedName>');
    const totals = 10 + matrix.rows.length;
    const hoursCols = ["B", "D", "F", "H"];
    const fteCols = ["C", "E", "G"];
    for (const [i, row] of matrix.rows.entries()) {
      const r = i + 10;
      assertFormula(staffing, `I${r}`, `SUM(B${r},D${r},F${r},H${r})`, row.totalHours);
      assertFormula(staffing, `J${r}`, `IF(MAX(C${r},E${r},G${r})>0,MAX(C${r},E${r},G${r}),"—")`, row.peakFte?.fte ?? "—");
      for (const [j, cell] of row.cells.entries()) {
        const hoursCol = hoursCols[j]!;
        const fteCol = fteCols[j];
        const d = 2 + i * matrix.columns.length + j;
        if (fteCol) {
          assertFormula(staffing, `${fteCol}${r}`, `IFERROR(${hoursCol}${r}/(${hoursCol}$8*ProductiveHoursPerDay),"—")`, cell.fte ?? "—");
        }
        assertFormula(data, `E${d}`, `Staffing!$${hoursCol}$${r}`, cell.hours);
        assertFormula(data, `F${d}`, `IFERROR(E${d}/(D${d}*G${d}),"—")`, cell.fte ?? "—");
        assertFormula(data, `G${d}`, "ProductiveHoursPerDay", matrix.productiveHoursPerDay);
      }
    }
    for (const [i, cell] of matrix.columnTotals.entries()) {
      const hoursCol = hoursCols[i]!;
      const fteCol = fteCols[i];
      assertFormula(staffing, `${hoursCol}${totals}`, `SUM(${hoursCol}10:${hoursCol}${totals - 1})`, cell.hours);
      if (fteCol) {
        assertFormula(staffing, `${fteCol}${totals}`, `IF(COUNT(${fteCol}10:${fteCol}${totals - 1})=0,"—",SUM(${fteCol}10:${fteCol}${totals - 1}))`, cell.fte ?? "—");
      }
    }
    assertFormula(staffing, `I${totals}`, `SUM(I10:I${totals - 1})`, matrix.grandTotalHours);
    const lastData = 1 + matrix.rows.length * matrix.columns.length;
    assertFormula(data, `E${lastData + 2}`, `SUM(E2:E${lastData})`, matrix.grandTotalHours);
  });

  it("reads back department-by-phase data as a filterable Excel table", () => {
    const wb = parseWorkbook(renderStaffingXlsx({
      project: { code: "P1", name: "Assembly Line" },
      exportedAt,
      matrix: sampleMatrix(true),
    }), 2);
    expect(wb.workbookXml).toContain('<sheet name="Data" sheetId="2" r:id="rId2"/>');
    expect(wb.sheetXml).toContain('<tablePart r:id="rId1"/>');
    expect(wb.files.get("xl/worksheets/_rels/sheet2.xml.rels")).toContain('Target="../tables/table1.xml"');
    const table = wb.files.get("xl/tables/table1.xml");
    expect(table).toContain('name="StaffingData" displayName="StaffingData" ref="A1:G17"');
    expect(table).toContain('<autoFilter ref="A1:G17"/>');
    const headers = ["Phase code", "Phase name", "Department", "Duration (working days)", "Hours", "FTE", "Productive hours per day"];
    expect([...table!.matchAll(/<tableColumn id="\d+" name="([^"]+)"\/>/g)].map(match => match[1])).toEqual(headers);
    const rowValues = (row: number) => [..."ABCDEFG"].map(col => wb.cells.get(`${col}${row}`)?.value);
    expect(rowValues(1)).toEqual(headers);
    expect(rowValues(2)).toEqual(["P1", "Design", "Mechanical", 10, 106.5, 1.5, 7.1]);
    expect(rowValues(4)).toEqual([null, "Commissioning", "Mechanical", null, 0, "—", 7.1]);
    expect(rowValues(9)).toEqual([null, "Not allocated to a phase", "Software", null, 30, "—", 7.1]);
    expect(wb.cells.has("A18")).toBe(false);
  });

  it("reads back a monthly timeline in app phase colours, laid out for A3 landscape printing", () => {
    const matrix = buildStaffingMatrix({
      productiveHoursPerDay: "7.1",
      departments: baseDepartments,
      workPackages: [],
      phases: [
        { ...basePhases[0]!, startDate: "2025-12-31", finishDate: "2026-01-01" },
        { ...basePhases[1]!, startDate: "2026-03-03", finishDate: "2026-03-13" },
        basePhases[2]!,
        { id: "release", code: "P4", name: "Release", startDate: "2026-03-14", finishDate: "2026-03-14" },
      ],
    });
    const wb = parseWorkbook(renderStaffingXlsx({ project: { code: "P1", name: "Line" }, exportedAt, matrix }), 3);
    expect(wb.workbookXml).toContain('<sheet name="Timeline" sheetId="3" r:id="rId3"/>');
    expect([..."ABCDE"].map(col => wb.cells.get(`${col}1`)?.value)).toEqual([
      "Phase", "2025-12", "2026-01", "2026-02", "2026-03",
    ]);
    expect([2, 3, 4, 5].map(row => wb.cells.get(`A${row}`)?.value)).toEqual([
      "Design", "Build", "Commissioning", "Release",
    ]);
    expect([..."BCDE"].map(col => wb.cells.get(`${col}2`)?.fill ?? null)).toEqual(["FFDDE6F5", "FFDDE6F5", null, null]);
    expect([..."BCDE"].map(col => wb.cells.get(`${col}3`)?.fill ?? null)).toEqual([null, null, null, "FFE6E0F2"]);
    expect([..."BCDE"].map(col => wb.cells.get(`${col}4`)?.fill ?? null)).toEqual([null, null, null, null]);
    expect(wb.cells.get("E5")?.fill).toBe("FFF4E8CF");
    expect(wb.sheetXml).toContain('<pageSetUpPr fitToPage="1"/>');
    expect(wb.sheetXml).toContain('<pageSetup paperSize="8" orientation="landscape" fitToWidth="1" fitToHeight="0"/>');
  });

  it("writes a Staffing sheet with name-only headers, working days, frozen headers and numeric totals", () => {
    const matrix = sampleMatrix(false);
    const bytes = renderStaffingXlsx({
      project: { code: "UNIMA-26", name: "Assembly Line" },
      exportedAt,
      matrix,
    });
    const wb = parseWorkbook(bytes);

    expect([...wb.files.keys()]).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
      "xl/worksheets/sheet3.xml",
      "xl/worksheets/_rels/sheet2.xml.rels",
      "xl/tables/table1.xml",
    ]);
    expect(topLevelElements(wb.workbookXml)).toEqual(["bookViews", "sheets", "definedNames", "calcPr"]);
    expect(topLevelElements(wb.sheetXml)).toEqual([
      "sheetPr", "sheetViews", "cols", "sheetData", "mergeCells", "pageMargins", "pageSetup", "headerFooter",
    ]);
    expect(wb.workbookXml).toContain('<sheet name="Staffing" sheetId="1" r:id="rId1"/>');
    expect(wb.workbookXml).toContain("&apos;Staffing&apos;!$5:$8");

    // Header block (no unallocated note when all hours are allocated).
    expect(wb.cells.get("A1")).toMatchObject({ kind: "text", value: "Project", bold: true });
    expect(wb.cells.get("B1")).toMatchObject({ kind: "text", value: "UNIMA-26 · Assembly Line" });
    expect(wb.cells.get("A2")).toMatchObject({ kind: "text", value: "Exported", bold: true });
    expect(wb.cells.get("B2")).toMatchObject({ kind: "text", value: "2026-12-03 14:25:09 UTC" });
    expect(wb.cells.get("A3")).toMatchObject({ kind: "text", value: "Productive hours per FTE day", bold: true });
    expect(wb.cells.get("B3")).toMatchObject({ kind: "number", value: 7.1, numFmt: "#,##0.0" });
    expect(wb.cells.get("C3")).toMatchObject({ kind: "text", value: "h" });
    expect(wb.cells.get("A4")).toBeUndefined();

    // Table headers on rows 5 through 8, frozen below row 8 (and col A).
    expect(wb.pane).toContain('xSplit="1"');
    expect(wb.pane).toContain('ySplit="8"');
    expect(wb.pane).toContain('topLeftCell="B9"');
    expect(wb.pane).toContain('state="frozen"');

    // Phase headers merged over each Hours/FTE pair (B5:C5, D5:E5, F5:G5), plus merges for phase codes, durations and totals.
    expect(wb.merges).toEqual(expect.arrayContaining([
      "B1:I1", "B2:I2", "B5:C5", "D5:E5", "F5:G5", "B6:C6", "B7:C7", "H5:H8", "I5:I8",
    ]));
    expect(wb.cells.get("A5")).toMatchObject({ kind: "text", value: "Department/Expertise", bold: true });
    expect(wb.cells.get("B5")).toMatchObject({ kind: "text", value: "Design", bold: true });
    expect(wb.cells.get("D5")).toMatchObject({ kind: "text", value: "Build", bold: true });
    expect(wb.cells.get("F5")).toMatchObject({ kind: "text", value: "Commissioning", bold: true });
    expect(wb.sheetXml).toContain('<row r="6" hidden="1">');
    expect(wb.cells.get("B6")?.value).toBe("P1");
    expect(wb.cells.get("D6")?.value).toBe("P2");
    expect(wb.cells.get("A7")?.value).toBe("Working days");
    expect(wb.cells.get("B7")).toMatchObject({ kind: "number", value: 10 });
    expect(wb.cells.get("D7")).toMatchObject({ kind: "number", value: 20 });
    expect(wb.cells.get("F7")).toMatchObject({ kind: "blank", value: null });
    expect(wb.cells.get("H5")).toMatchObject({ kind: "text", value: "Total hours", bold: true });
    expect(wb.cells.get("I5")).toMatchObject({ kind: "text", value: "Peak FTE", bold: true });
    expect(["B8", "C8", "D8", "E8", "F8", "G8"].map(ref => wb.cells.get(ref)?.value)).toEqual([
      "Hours", "FTE", "Hours", "FTE", "Hours", "FTE",
    ]);

    // Data rows (9..12): Mechanical, Software, Legacy Controls (Retired), No Department/Expertise.
    expect(wb.cells.get("A9")).toMatchObject({ kind: "text", value: "Mechanical" });
    expect(wb.cells.get("B9")).toMatchObject({ kind: "number", value: 106.5, numFmt: "#,##0.0" });
    expect(wb.cells.get("C9")).toMatchObject({ kind: "number", value: 1.5, numFmt: "#,##0.00" });
    expect(wb.cells.get("D9")).toMatchObject({ kind: "number", value: 35.5, numFmt: "#,##0.0" });
    expect(wb.cells.get("E9")).toMatchObject({ kind: "number", value: 0.25, numFmt: "#,##0.00" });
    expect(wb.cells.get("F9")).toMatchObject({ kind: "number", value: 0, numFmt: "#,##0.0" });
    expect(wb.cells.get("G9")).toMatchObject({ kind: "text", value: "—" });
    expect(wb.cells.get("H9")).toMatchObject({ kind: "number", value: 142, numFmt: "#,##0.0", bold: true });
    expect(wb.cells.get("I9")).toMatchObject({ kind: "number", value: 1.5, numFmt: "#,##0.00", bold: true });

    expect(wb.cells.get("A11")).toMatchObject({ kind: "text", value: "Legacy Controls (Retired)" });
    expect(wb.cells.get("F11")).toMatchObject({ kind: "number", value: 50, numFmt: "#,##0.0" });
    expect(wb.cells.get("G11")).toMatchObject({ kind: "text", value: "—" });
    expect(wb.cells.get("I11")).toMatchObject({ kind: "text", value: "—" });

    expect(wb.cells.get("A12")).toMatchObject({ kind: "text", value: NO_DEPARTMENT_LABEL });

    // Totals row (row 13).
    expect(wb.cells.get("A13")).toMatchObject({ kind: "text", value: "Phase total", bold: true });
    expect(wb.cells.get("B13")).toMatchObject({ kind: "number", value: 124.25, numFmt: "#,##0.0", bold: true });
    expect(wb.cells.get("C13")).toMatchObject({ kind: "number", value: 1.75, numFmt: "#,##0.00", bold: true });
    expect(wb.cells.get("D13")).toMatchObject({ kind: "number", value: 319.5, numFmt: "#,##0.0", bold: true });
    expect(wb.cells.get("E13")).toMatchObject({ kind: "number", value: 2.25, numFmt: "#,##0.00", bold: true });
    expect(wb.cells.get("F13")).toMatchObject({ kind: "number", value: 50, numFmt: "#,##0.0", bold: true });
    expect(wb.cells.get("G13")).toMatchObject({ kind: "text", value: "—", bold: true });
    expect(wb.cells.get("H13")).toMatchObject({ kind: "number", value: 493.75, numFmt: "#,##0.0", bold: true });
    expect(wb.cells.get("I13")).toMatchObject({ kind: "blank", value: null, bold: true });

    // No UUIDs or docProps anywhere in the workbook XML.
    const allXml = [...wb.files.values()].join("\n");
    expect(allXml).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(allXml).not.toContain("docProps");
    expect(wb.cells.get("B1")?.formula).toBeUndefined();
  });

  it("matches every on-screen Staffing table value from the exact same domain output, including unallocated hours and note", () => {
    const matrix = sampleMatrix(true);
    const bytes = renderStaffingXlsx({ project: { code: "UNIMA-26", name: "Assembly Line" }, exportedAt, matrix });
    const wb = parseWorkbook(bytes);
    const data = parseWorkbook(bytes, 2);

    // Unallocated hours note shifts header block to rows 1..4 and table headers to rows 6..9.
    expect(wb.cells.get("A4")).toMatchObject({ kind: "text", value: "Unallocated hours", bold: true });
    expect(wb.cells.get("B4")?.value).toBe("Included in Total hours. Unallocated hours have no FTE.");
    expect(wb.pane).toContain('ySplit="9"');
    expect(wb.pane).toContain('topLeftCell="B10"');
    expect(wb.workbookXml).toContain("&apos;Staffing&apos;!$6:$9");

    // Layout: 3 phase pairs (B-G), Not allocated Hours (H), Total hours (I), Peak FTE (J).
    expect(wb.cells.get("H6")).toMatchObject({ kind: "text", value: "Not allocated to a phase", bold: true });
    expect(wb.cells.get("H9")).toMatchObject({ kind: "text", value: "Hours", bold: true });
    expect(wb.cells.get("I6")).toMatchObject({ kind: "text", value: "Total hours", bold: true });
    expect(wb.cells.get("J6")).toMatchObject({ kind: "text", value: "Peak FTE", bold: true });
    expect(wb.merges).toContain("B4:J4");

    // Compare every department row and totals row against the exact on-screen Staffing values from `matrix`.
    const firstDataRow = 10;
    const screenRows = matrix.rows.map((row, rowIndex) => {
      const r = firstDataRow + rowIndex;
      const expectedRow: Array<{ ref: string; kind: "number" | "text"; hoursOrFte: string | null; decimals: number }> = [];
      let col = 1;
      for (let c = 0; c < matrix.columns.length; c++) {
        const column = matrix.columns[c]!;
        const cell = row.cells[c]!;
        expectedRow.push({ ref: `${colRef(col)}${r}`, kind: "number", hoursOrFte: cell.hours, decimals: 1 });
        col++;
        if (column.kind === "phase") {
          expectedRow.push({
            ref: `${colRef(col)}${r}`,
            kind: cell.fte === null ? "text" : "number",
            hoursOrFte: cell.fte,
            decimals: 2,
          });
          col++;
        }
      }
      expectedRow.push({ ref: `${colRef(col)}${r}`, kind: "number", hoursOrFte: row.totalHours, decimals: 1 });
      expectedRow.push({
        ref: `${colRef(col + 1)}${r}`,
        kind: row.peakFte === null ? "text" : "number",
        hoursOrFte: row.peakFte?.fte ?? null,
        decimals: 2,
      });
      return expectedRow;
    });

    for (const expectedRow of screenRows) {
      for (const expectedCell of expectedRow) {
        const actual = wb.cells.get(expectedCell.ref)!;
        expect(actual.kind, expectedCell.ref).toBe(expectedCell.kind);
        expect(actual.numFmt, expectedCell.ref).toBe(
          expectedCell.decimals === 1 ? "#,##0.0" : "#,##0.00",
        );
        const screenComparable = expectedCell.hoursOrFte === null
          ? "—"
          : expectedCell.decimals === 2
            ? displayFte(expectedCell.hoursOrFte)
            : formatExactHours(expectedCell.hoursOrFte);
        const workbookComparable = actual.kind === "text"
          ? actual.value
          : expectedCell.decimals === 2
            ? decimal(String(actual.value)).toDecimalPlaces(2, ExactDecimal.ROUND_HALF_UP).toFixed()
            : formatExactHours(String(actual.value));
        expect(workbookComparable, expectedCell.ref).toBe(screenComparable);
      }
    }

    // Data has one row for each department/phase cell, including zero hours and unavailable FTE.
    let dataRow = 2;
    let dataTotal = decimal("0");
    for (const row of matrix.rows) {
      for (const [index, phase] of matrix.columns.entries()) {
        const screen = row.cells[index]!;
        expect(data.cells.get(`A${dataRow}`)?.value).toBe(phase.kind === "phase" ? phase.code : null);
        expect(data.cells.get(`B${dataRow}`)?.value).toBe(phase.name);
        expect(data.cells.get(`C${dataRow}`)?.value).toBe(row.retired ? `${row.name} (Retired)` : row.name);
        expect(data.cells.get(`D${dataRow}`)?.value).toBe(phase.kind === "phase" ? phase.workingDays : null);
        const hours = data.cells.get(`E${dataRow}`)!;
        expect(hours.kind).toBe("number");
        expect(formatExactHours(String(hours.value))).toBe(formatExactHours(screen.hours));
        dataTotal = dataTotal.plus(String(hours.value));
        const fte = data.cells.get(`F${dataRow}`)!;
        expect(fte.kind).toBe(screen.fte === null ? "text" : "number");
        expect(fte.kind === "text" ? fte.value : displayFte(String(fte.value))).toBe(screen.fte === null ? "—" : displayFte(screen.fte));
        dataRow++;
      }
    }
    expect(data.cells.has(`A${dataRow}`)).toBe(false);
    expect(dataTotal.toString()).toBe(matrix.grandTotalHours);

    // Verify totals row matches matrix.columnTotals and matrix.grandTotalHours.
    const totalsRow = firstDataRow + matrix.rows.length;
    expect(wb.cells.get(`H${totalsRow}`)).toMatchObject({ kind: "number", value: 30, numFmt: "#,##0.0", bold: true });
    expect(wb.cells.get(`I${totalsRow}`)).toMatchObject({ kind: "number", value: 523.75, numFmt: "#,##0.0", bold: true });
    expect(wb.cells.get(`J${totalsRow}`)).toMatchObject({ kind: "blank", value: null, bold: true });
    // Verify sum of department total hours in the workbook equals grand total in the workbook.
    const deptTotalSum = matrix.rows
      .map((_, index) => decimal(String(wb.cells.get(`I${firstDataRow + index}`)!.value)))
      .reduce((sum, value) => sum.plus(value), decimal("0"));
    expect(deptTotalSum.toNumber()).toBe(wb.cells.get(`I${totalsRow}`)!.value);
  });

  it("formats productive hours cleanly for integer, 1-decimal and 2-decimal settings and handles repeating FTE decimals", () => {
    const integerRate = buildStaffingMatrix({
      productiveHoursPerDay: "8",
      departments: [baseDepartments[0]!],
      phases: [basePhases[0]!],
      workPackages: [wp("w1", mechId, "10", [[designId, "10"]])],
    });
    const wbInt = parseWorkbook(renderStaffingXlsx({ project: { code: "P1", name: "One" }, exportedAt, matrix: integerRate }));
    expect(wbInt.cells.get("B3")).toMatchObject({ kind: "number", value: 8, numFmt: "#,##0" });
    expect(wbInt.cells.get("C9")).toMatchObject({ kind: "number", value: 0.125, numFmt: "#,##0.00" });

    const twoDecRate = buildStaffingMatrix({
      productiveHoursPerDay: "7.25",
      departments: [baseDepartments[0]!],
      phases: [basePhases[0]!],
      workPackages: [wp("w1", mechId, "10", [[designId, "10"]])],
    });
    const wbTwo = parseWorkbook(renderStaffingXlsx({ project: { code: "P2", name: "Two" }, exportedAt, matrix: twoDecRate }));
    expect(wbTwo.cells.get("B3")).toMatchObject({ kind: "number", value: 7.25, numFmt: "#,##0.00" });
    expect(wbTwo.cells.get("C9")?.kind).toBe("number");
    expect(Number(wbTwo.cells.get("C9")?.value)).toBeCloseTo(10 / 72.5, 12);
  });

  it("handles an empty matrix without phases or rows and sanitizes formula-like or illegal text safely", () => {
    const empty = buildStaffingMatrix({
      productiveHoursPerDay: "7.1",
      departments: [],
      phases: [],
      workPackages: [],
    });
    const bytes = renderStaffingXlsx({
      project: { code: '=HYPERLINK("https://example.test")', name: "A & <B> _x000A_\u0000\u0001\ud800 😀" },
      exportedAt,
      matrix: empty,
    });
    const wb = parseWorkbook(bytes);
    const data = parseWorkbook(bytes, 2);
    const timeline = parseWorkbook(bytes, 3);
    expect(data.cells.get("A1")?.value).toBe("Phase code");
    expect(data.sheetXml).not.toContain("<tableParts");
    expect(data.files.has("xl/worksheets/_rels/sheet2.xml.rels")).toBe(false);
    expect(data.files.has("xl/tables/table1.xml")).toBe(false);
    expect(data.files.get("[Content_Types].xml")).not.toContain("/xl/tables/table1.xml");
    expect(data.cells.has("A2")).toBe(false);
    expect(timeline.cells.get("A1")?.value).toBe("Phase");
    expect(timeline.cells.has("B1")).toBe(false);
    expect(wb.cells.get("B1")).toMatchObject({
      kind: "text",
      value: '=HYPERLINK("https://example.test") · A & <B> _x005F_x000A_ 😀',
    });
    expect(wb.sheetXml).not.toMatch(/[\u0000\u0001\ud800-\udfff]/u);
    expect(wb.cells.get("B1")?.formula).toBeUndefined();
    expect(wb.cells.get("A9")).toMatchObject({ kind: "text", value: "Phase total", bold: true });
    expect(wb.cells.get("B9")).toMatchObject({ kind: "number", value: 0, numFmt: "#,##0.0", bold: true });
    expect(wb.cells.get("C9")).toMatchObject({ kind: "blank", value: null, bold: true });
  });

  it("widens numeric columns to fit large figures so Excel never shows ####", () => {
    const big = buildStaffingMatrix({
      productiveHoursPerDay: "7.1",
      departments: [baseDepartments[0]!],
      phases: [basePhases[0]!],
      workPackages: [wp("w1", mechId, "1234567890.5", [[designId, "1234567890.5"]])],
    });
    const wb = parseWorkbook(renderStaffingXlsx({ project: { code: "BIG", name: "Large" }, exportedAt, matrix: big }));
    // "1,234,567,890.5" is 15 chars -> width >= 17
    expect(wb.widths[1]).toBeGreaterThanOrEqual(17);
    expect(wb.widths[3]).toBeGreaterThanOrEqual(17);
  });
});
