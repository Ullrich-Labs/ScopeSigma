import { crc32, inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildCustomerReport, customerReportTables } from "@/domain/delta/customer-report";
import { compareBaselines } from "@/domain/delta/compare-baselines";
import { item, snapshot } from "@/domain/delta/comparison-fixtures";
import { customerReportFixture } from "@/domain/delta/customer-report-fixture";
import { customerReportDisposition, customerReportFilename, renderCustomerReportXlsx } from "./customer-report-xlsx";

const report = () => buildCustomerReport(customerReportFixture().comparison, { includeInternalReasons: false, branchLevels: "all", generatedAt: "2026-10-31T12:00:00Z" });

function unzip(bytes: Buffer) {
  const files = new Map<string, string>();
  const end = bytes.length - 22;
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  let directory = bytes.readUInt32LE(end + 16);
  const count = bytes.readUInt16LE(end + 10);
  expect(count).toBe(bytes.readUInt16LE(end + 8));
  for (let index = 0; index < count; index++) {
    expect(bytes.readUInt32LE(directory)).toBe(0x02014b50);
    const size = bytes.readUInt32LE(directory + 20), length = bytes.readUInt32LE(directory + 24), offset = bytes.readUInt32LE(directory + 42);
    const nameLength = bytes.readUInt16LE(directory + 28);
    const name = bytes.subarray(directory + 46, directory + 46 + nameLength).toString();
    expect(bytes.readUInt32LE(offset)).toBe(0x04034b50);
    expect(bytes.readUInt16LE(offset + 8)).toBe(8);
    expect(bytes.readUInt16LE(directory + 10)).toBe(8);
    expect(bytes.readUInt32LE(offset + 18)).toBe(size);
    expect(bytes.readUInt32LE(offset + 22)).toBe(length);
    expect(bytes.subarray(offset + 30, offset + 30 + bytes.readUInt16LE(offset + 26)).toString()).toBe(name);
    const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28);
    const output = inflateRawSync(bytes.subarray(start, start + size));
    expect(output.length).toBe(length);
    expect(crc32(output)).toBe(bytes.readUInt32LE(offset + 14));
    expect(crc32(output)).toBe(bytes.readUInt32LE(directory + 16));
    files.set(name, output.toString());
    directory += 46 + nameLength + bytes.readUInt16LE(directory + 30) + bytes.readUInt16LE(directory + 32);
  }
  expect(directory).toBe(end);
  return files;
}

function widths(xml: string): number[] {
  return [...xml.matchAll(/<col min="\d+" max="\d+" width="([\d.]+)" customWidth="1"\/>/g)].map(match => Number(match[1]));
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

describe("customer report SpreadsheetML", () => {
  it("keeps exact decimals in whole-hours numeric cells and adds a merged note after Change h", () => {
    const r = report();
    r.totalA = "1234.567891";
    r.delta = "-0.25";
    const files = unzip(renderCustomerReportXlsx(r));
    const summary = files.get("xl/worksheets/sheet1.xml")!;
    expect(summary).toContain('<c r="B7" s="2"><v>1234.567891</v></c>');
    expect(summary).toContain('<c r="B9" s="3"><v>-0.25</v></c>');
    expect(summary).toContain('Figures are rounded to whole hours. A total can differ slightly from the sum of its rows.');
    expect(summary).toContain('<mergeCell ref="A10:B10"/>');
  });

  it("writes complete ZIP relationships, fixed sheets, bold headers, notes, exact totals and identifier-free XML", () => {
    const files = unzip(renderCustomerReportXlsx(report()));
    expect([...files.keys()]).toEqual(expect.arrayContaining(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml"]));
    const workbook = files.get("xl/workbook.xml")!;
    for (const name of ["Summary", "Change by type", "Work packages", "Branches", "Departments &amp; Expertise", "Machines", "Reasons", "Tags"]) expect(workbook).toContain(`name="${name}"`);
    expect(files.get("xl/styles.xml")).toContain("<b/>");
    // Both integers and decimals use whole-hours number formats.
    expect(files.get("xl/worksheets/sheet1.xml")).toContain('<c r="B7" s="2"><v>10</v></c>');
    expect(files.get("xl/worksheets/sheet1.xml")).toContain('<c r="B8" s="2"><v>13</v></c>');
    expect(files.get("xl/worksheets/sheet1.xml")).toContain('<c r="B9" s="3"><v>3</v></c>');
    expect(files.get("xl/styles.xml")).toContain('<numFmt numFmtId="164" formatCode="#,##0"/>');
    expect(files.get("xl/styles.xml")).toContain('<alignment vertical="top" wrapText="1"/>');
    expect(files.get("xl/worksheets/sheet2.xml")).toContain('<mergeCell ref="A1:C1"/>');
    expect(files.get("xl/worksheets/sheet2.xml")).toMatch(/<row r="1" ht="(\d+)" customHeight="1">/);
    expect(Number(files.get("xl/worksheets/sheet2.xml")!.match(/<row r="1" ht="(\d+)"/)![1])).toBeGreaterThanOrEqual(33);
    const all = [...files.values()].join("\n");
    expect(all).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Z]{2,}_[A-Z_]+/);
    expect(all).not.toContain("Private negotiating");
    expect(all).toContain("do not add these rows up");
    const summary = files.get("xl/worksheets/sheet1.xml");
    expect(summary).toContain("2026-10-01 12:00:00 UTC");
    expect(summary).toContain("2026-10-02 12:00:00 UTC");
    expect(summary).toContain("2026-10-31 12:00:00 UTC");
    expect(all).toContain("No effect on work-package hours");
    expect(all).toContain("No customer explanation recorded");
    expect(all).toContain("No reference");
    expect(all).toContain("Their hours are not split between machines.");
    expect(all).not.toContain("docProps");
    expect(files.get("xl/worksheets/sheet2.xml")).toContain('r="A2" s="1"');
    for (let index = 1; index <= 9; index++) {
      expect(files.get("xl/_rels/workbook.xml.rels")).toContain(`Target="worksheets/sheet${index}.xml"`);
      expect(files.get("[Content_Types].xml")).toContain(`PartName="/xl/worksheets/sheet${index}.xml"`);
    }
  });

  it("sets A4 landscape fit-to-width, narrow margins and only page numbers on every sheet", () => {
    const files = unzip(renderCustomerReportXlsx(report()));
    const sheets = [...files].filter(([name]) => name.startsWith("xl/worksheets/"));
    expect(sheets).toHaveLength(9);
    for (const [, xml] of sheets) {
      expect(xml).toContain('<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>');
      expect(xml).toContain('<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>');
      expect(xml).toContain('<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>');
      expect(xml.match(/<headerFooter>.*?<\/headerFooter>/)?.[0]).toBe('<headerFooter><oddFooter>&amp;CPage &amp;P of &amp;N</oddFooter></headerFooter>');
    }
  });

  it.each([true, false])("freezes and repeats table headings with correctly indexed quoted names (tags: %s)", includeTags => {
    const r = report();
    if (!includeTags) r.tags = [];
    const files = unzip(renderCustomerReportXlsx(r));
    const names = ["Summary", "Change by type", "Item changes", "Reasons", "Branches", "Departments &amp; Expertise", "Machines", ...(includeTags ? ["Tags"] : []), "Work packages"];
    const workbook = files.get("xl/workbook.xml")!;
    const titles = [...workbook.matchAll(/<definedName name="_xlnm.Print_Titles" localSheetId="(\d+)">(.*?)<\/definedName>/g)];
    expect(titles.map(match => [Number(match[1]), match[2]])).toEqual(names.slice(1).map((name, index) => [index + 1, `&apos;${name}&apos;!$2:$2`]));
    names.forEach((name, index) => {
      expect(workbook).toContain(`<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`);
      const xml = files.get(`xl/worksheets/sheet${index + 1}.xml`)!;
      if (index === 0) {
        expect(xml).toContain('<sheetViews><sheetView workbookViewId="0"></sheetView></sheetViews>');
        expect(xml).not.toContain("<pane");
      } else expect(xml).toContain('<sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A3" sqref="A3"/></sheetView></sheetViews>');
    });
  });

  it("keeps every table header present and bold, with signed changes independent of colour", () => {
    const r = report(), files = unzip(renderCustomerReportXlsx(r));
    const styles = files.get("xl/styles.xml")!;
    const fonts = [...styles.match(/<fonts[^>]*>(.*?)<\/fonts>/s)![1]!.matchAll(/<font>(.*?)<\/font>/gs)];
    const formats = [...styles.match(/<cellXfs[^>]*>(.*?)<\/cellXfs>/s)![1]!.matchAll(/<xf\b[^>]*fontId="(\d+)"[^>]*>/g)];
    customerReportTables(r).forEach((table, index) => {
      const sheet = files.get(`xl/worksheets/sheet${index + 2}.xml`)!;
      const header = sheet.match(/<row r="2"[^>]*>(.*?)<\/row>/s)![1]!;
      const cells = [...header.matchAll(/<c r="[^"]+" s="(\d+)"[^>]*>.*?<t[^>]*>(.*?)<\/t>.*?<\/c>/gs)];
      expect(cells.map(cell => cell[2])).toEqual(table.headings);
      for (const cell of cells) expect(fonts[Number(formats[Number(cell[1])]![1])]![1]).toContain("<b/>");
      expect(sheet).toContain('state="frozen"');
      expect(sheet).not.toContain("conditionalFormatting");
    });
    const numberFormats = [...styles.matchAll(/<numFmt [^>]*formatCode="([^"]+)"/g)].map(match => match[1]!);
    expect(numberFormats.some(format => format.includes("+") && format.includes("-"))).toBe(true);
    expect(numberFormats.join(" ")).not.toMatch(/\[(?:Red|Green|Color\d+)\]/i);
    // Resolve actual positive and negative Change h cells through cellXfs to
    // numFmt, so an unused signed format cannot make this regression pass.
    const xfs = [...styles.match(/<cellXfs[^>]*>(.*?)<\/cellXfs>/s)![1]!.matchAll(/<xf\b[^>]*numFmtId="(\d+)"[^>]*>/g)];
    const byId = new Map([...styles.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]+)"/g)].map(match => [match[1]!, match[2]!]));
    const deltaCells = customerReportTables(r).flatMap((table, index) => {
      const deltaColumn = table.headings.findIndex(heading => heading === "Change h" || heading === "Net change h");
      if (deltaColumn < 0) return [];
      const sheet = files.get(`xl/worksheets/sheet${index + 2}.xml`)!;
      return [...sheet.matchAll(/<c r="([A-Z]+)(\d+)" s="(\d+)"><v>([^<]+)<\/v><\/c>/g)]
        .filter(cell => cell[1] === String.fromCharCode(65 + deltaColumn) && Number(cell[2]) >= 3)
        .map(cell => ({ style: Number(cell[3]), value: Number(cell[4]) }));
    });
    for (const sign of [1, -1]) {
      const cell = deltaCells.find(cell => Math.sign(cell.value) === sign);
      expect(cell, `A ${sign > 0 ? "positive" : "negative"} delta must exercise its assigned format`).toBeDefined();
      const format = byId.get(xfs[cell!.style]![1]!);
      expect(format).toBeDefined();
      const [positive, negative] = format!.split(";");
      expect(positive).toMatch(/^\+/); expect(negative).toMatch(/^-/);
    }
  });

  it("keeps every worksheet and workbook child in strict SpreadsheetML order", () => {
    const files = unzip(renderCustomerReportXlsx(report()));
    expect(topLevelElements(files.get("xl/workbook.xml")!)).toEqual(["bookViews", "sheets", "definedNames"]);
    expect(files.get("xl/workbook.xml")).toContain("<bookViews><workbookView/></bookViews>");
    for (let index = 1; index <= 9; index++) {
      expect(topLevelElements(files.get(`xl/worksheets/sheet${index}.xml`)!)).toEqual([
        "sheetPr", "sheetViews", "cols", "sheetData", "mergeCells", "pageMargins", "pageSetup", "headerFooter",
      ]);
    }
  });

  it("sizes numeric columns narrower than text, reserves long text space and bounds table widths", () => {
    const r = report(), files = unzip(renderCustomerReportXlsx(r));
    expect(widths(files.get("xl/worksheets/sheet1.xml")!)).toEqual([22, 70]);
    customerReportTables(r).forEach((table, index) => {
      const actual = widths(files.get(`xl/worksheets/sheet${index + 2}.xml`)!);
      expect(actual).toHaveLength(table.headings.length);
      expect(actual[0]).toBe(46);
      expect(actual.reduce((total, width) => total + width, 0)).toBeLessThanOrEqual(190);
      table.headings.forEach((heading, col) => {
        if (table.rows.every(row => typeof row[col] === "number" || typeof row[col] === "object")) {
          expect(actual[col]).toBe(13);
          expect(actual[col]).toBeLessThan(actual[0]!);
        } else if (col > 0 && /after|explanation|what changed/i.test(heading)) expect(actual[col]).toBe(54);
        else if (heading === "Branch") expect(actual[col]).toBe(30);
      });
    });
  });

  it("preserves narrow numeric columns and wide text columns even in empty tables", () => {
    const r = report(); r.drivers = []; r.structure = []; r.reasons = []; r.workPackages = [];
    const files = unzip(renderCustomerReportXlsx(r));
    expect(widths(files.get("xl/worksheets/sheet2.xml")!)).toEqual([46, 13, 13]);
    expect(widths(files.get("xl/worksheets/sheet3.xml")!)).toEqual([46, 54, 54]);
    expect(widths(files.get("xl/worksheets/sheet4.xml")!)).toEqual([46, 54, 13, 13]);
    expect(widths(files.get("xl/worksheets/sheet9.xml")!)).toEqual([46, 30, 54, 13, 13, 13]);
  });

  it("merges Summary single-cell text rows across both columns with explicit heights", () => {
    const r = report(); r.notes.push("A long synthetic note ".repeat(12).trim());
    const xml = unzip(renderCustomerReportXlsx(r)).get("xl/worksheets/sheet1.xml")!;
    const rows = [...xml.matchAll(/<row r="(\d+)"([^>]*)>(.*?)<\/row>/g)];
    const single = rows.filter(row => (row[3]!.match(/<c /g) ?? []).length === 1);
    expect(single.length).toBeGreaterThanOrEqual(2);
    for (const row of single) {
      expect(xml).toContain(`<mergeCell ref="A${row[1]}:B${row[1]}"/>`);
      expect(row[2]).toMatch(/ ht="\d+" customHeight="1"/);
    }
    const long = single.find(row => row[3]!.includes("A long synthetic note"))!;
    expect(Number(long[2]!.match(/ht="(\d+)"/)![1])).toBe(Math.ceil(("A long synthetic note ".repeat(12).trim()).length / 92) * 15 + 3);
    for (const row of rows.filter(row => (row[3]!.match(/<c /g) ?? []).length === 2)) expect(xml).not.toContain(`<mergeCell ref="A${row[1]}:`);
  });

  it("widens numeric table columns to their longest formatted value so Excel never shows ####", () => {
    const r = report();
    r.workPackages[0]!.before = "123456789012345.000000"; // 15 digits, numeric: "123,456,789,012,345"
    r.workPackages[0]!.after = "1234567890123456.123456"; // The file preserves the full numeric value.
    r.workPackages.push({ ...r.workPackages[0]!, before: "1", after: "1", delta: "-12345.123456" }); // whole-hours display: "-12,345"
    const xml = unzip(renderCustomerReportXlsx(r)).get("xl/worksheets/sheet9.xml")!;
    expect(widths(xml)).toEqual([46, 30, 54, 21, 23, 13]);
    expect(xml).toMatch(/<c r="F4" s="3"><v>-12345.123456<\/v><\/c>/);
    expect(xml).toMatch(/<c r="D3" s="2"><v>123456789012345<\/v><\/c>/);
    expect(xml).toContain('<c r="E3" s="2"><v>1234567890123456.123456</v></c>');
  });

  it.each([false, true])("writes the branch row of a node retyped between group and work package, nested rows indented (reverse %s)", reverse => {
    const a = snapshot("A", [item("root", null), item("p", "root"), item("x", "p"), item("g", "x"), item("y", "g", "5"), item("z", "x", "7")]);
    const b = snapshot("B", [item("root", null), item("p", "root"), item("x", "p", "12"), item("w", "p", "1")]);
    const r = buildCustomerReport(reverse ? compareBaselines(b, a) : compareBaselines(a, b), { includeInternalReasons: false, branchLevels: "all", generatedAt: "2026-11-03T00:00:00Z" });
    const xml = unzip(renderCustomerReportXlsx(r)).get("xl/worksheets/sheet5.xml")!;
    const text = (ref: string) => xml.match(new RegExp(`<c r="${ref}"[^>]*t="inlineStr"><is><t xml:space="preserve">([^<]*)</t>`))?.[1];
    const number = (ref: string) => xml.match(new RegExp(`<c r="${ref}"[^>]*><v>([^<]*)</v>`))?.[1];
    expect(text("A2")).toBe("Branches");
    expect([text("A3"), text("A4"), text("A5")]).toEqual(["p p", `　x x (${reverse ? "previously" : "now"} a work package)`, `　　g g${reverse ? "" : " (removed)"}`]);
    expect([3, 4, 5].map(row => number(`B${row}`))).toEqual(["1", "2", "3"]);
    expect([3, 4, 5].map(row => [number(`C${row}`), number(`D${row}`), number(`E${row}`)])).toEqual(reverse
      ? [["13", "12", "-1"], ["12", "12", "0"], ["0", "5", "5"]]
      : [["12", "13", "1"], ["12", "12", "0"], ["5", "0", "-5"]]);
    expect(xml).not.toContain('r="A6"');
  });

  it("right-aligns headings of numeric columns only", () => {
    const files = unzip(renderCustomerReportXlsx(report()));
    expect(files.get("xl/styles.xml")).toContain('<cellXfs count="5">');
    expect(files.get("xl/styles.xml")).toContain('<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="right" vertical="top" wrapText="1"/></xf></cellXfs>');
    const sheet = files.get("xl/worksheets/sheet9.xml")!;
    for (const ref of ["A2", "B2", "C2"]) expect(sheet).toContain(`<c r="${ref}" s="1" t="inlineStr">`);
    for (const ref of ["D2", "E2", "F2"]) expect(sheet).toContain(`<c r="${ref}" s="4" t="inlineStr">`);
    expect(files.get("xl/worksheets/sheet1.xml")).not.toContain('s="6"');
  });

  it("computes merged note heights from each table's actual column widths", () => {
    const r = report(), files = unzip(renderCustomerReportXlsx(r));
    let differsFromOldWidths = false;
    customerReportTables(r).forEach((table, index) => {
      const xml = files.get(`xl/worksheets/sheet${index + 2}.xml`)!;
      const totalWidth = widths(xml).reduce((total, width) => total + width, 0);
      const height = (width: number) => table.note.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / width)), 0) * 15 + 3;
      expect(xml).toContain(`<row r="1" ht="${height(totalWidth)}" customHeight="1">`);
      if (height(totalWidth) !== height(42 + 25 * (table.headings.length - 1))) differsFromOldWidths = true;
    });
    expect(differsFromOldWidths).toBe(true);
  });

  it("escapes XML and literal Excel escapes, strips illegal controls and lone surrogates, and leaves formulas inert", () => {
    const r = report();
    r.project.name = '=HYPERLINK("https://example.com") & < > \' _x000A_ _X0041_\u0000\u0001\u000b\ufffe\uffff\ud800 A\udc00 😀';
    r.notes.push("+SUM(A1)\n@SUM(A1)\t-SUM(A1)");
    const all = [...unzip(renderCustomerReportXlsx(r)).values()].join("\n");
    expect(all).toContain('=HYPERLINK(&quot;https://example.com&quot;) &amp; &lt; &gt; &apos; _x005F_x000A_ _x005F_X0041_ A 😀');
    expect(all).toContain("+SUM(A1)\n@SUM(A1)\t-SUM(A1)");
    expect(all).not.toMatch(/[\u0000\u0001\u000b\ufffe\uffff\ud800-\udfff]/u);
    expect(all).not.toContain("<f>");
    expect(all).toContain('t="inlineStr"');
  });

  it("truncates cells visibly at Excel's limit without breaking a surrogate pair", () => {
    const r = report(); r.project.code = ""; r.project.name = "😀".repeat(17000);
    const xml = unzip(renderCustomerReportXlsx(r)).get("xl/worksheets/sheet1.xml")!;
    const text = [...xml.matchAll(/<t xml:space="preserve">(.*?)<\/t>/gs)].map(match => match[1]!).find(value => value.includes("[truncated]"))!;
    expect(text).toContain("… [truncated]"); expect(text.length).toBeLessThanOrEqual(32767);
    expect(text).not.toMatch(/[\ud800-\udfff]/u);
  });

  it("writes full stored precision into numeric XML", () => {
    const r = report(); r.totalA = "123456789012345.000000"; r.totalB = "1234567890123456.123456"; r.delta = "-0.0000001";
    const xml = unzip(renderCustomerReportXlsx(r)).get("xl/worksheets/sheet1.xml")!;
    expect(xml).toContain('<c r="B7" s="2"><v>123456789012345</v></c>');
    expect(xml).toContain('<c r="B8" s="2"><v>1234567890123456.123456</v></c>');
    expect(xml).toContain('<c r="B9" s="3"><v>-0.0000001</v>');
  });

  it("omits absent tags and includes printed blockers, direction and optional internal reasons", () => {
    const r = report(); r.tags = []; r.reconciled = false; r.directionNote = "Baseline A is newer than Baseline B"; r.reasons[0]!.internalReason = "Explicitly included";
    const files = unzip(renderCustomerReportXlsx(r));
    expect(files.get("xl/workbook.xml")).not.toContain('name="Tags"');
    const all = [...files.values()].join("\n");
    expect(all).toContain("Totals do not match. Do not share this report.");
    expect(all).toContain(r.directionNote); expect(all).toContain("Internal reason: Explicitly included");
  });

  it("sends ASCII-safe RFC filenames built only from project and baseline references", () => {
    const r = report(); r.project.code = '工程\r\n"/..'; r.baselineA.versionLabel = null; r.baselineA.name = "Révision A"; r.baselineB.versionLabel = "V2😀";
    expect(customerReportFilename(r)).toBe("工程-Révision-A-to-V2.xlsx");
    const disposition = customerReportDisposition(r);
    expect(disposition).toMatch(/^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
    expect(disposition).not.toMatch(/[\r\n]/);
    expect(disposition).toContain(encodeURIComponent("工程-Révision-A-to-V2.xlsx"));
  });

  it("strips decomposed combining marks from the ASCII filename while preserving filename*", () => {
    const r = report(); r.project.code = "P"; r.baselineA.versionLabel = "V1"; r.baselineB.versionLabel = "V-Ü2";
    expect(customerReportDisposition(r)).toBe(`attachment; filename="P-V1-to-V-U2.xlsx"; filename*=UTF-8''${encodeURIComponent("P-V1-to-V-Ü2.xlsx")}`);
  });
});
