import { crc32, deflateRawSync } from "node:zlib";
import { decimal } from "@/domain/decimal";
import { customerReportBlockers, customerReportRoundingNote, customerReportTables, formatCustomerHours, formatReportUtc, type CustomerCell, type CustomerReport, type CustomerTable } from "@/domain/delta/customer-report";

const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relationships = "http://schemas.openxmlformats.org/package/2006/relationships";

/** Excel counts UTF-16 units. Truncation and cleaning must not leave a lone surrogate. */
function cellText(value: string): string {
  let text = [...value].filter(char => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(char)).join("");
  const marker = "… [truncated]";
  if (text.length > 32767) text = text.slice(0, 32767 - marker.length).replace(/[\uD800-\uDBFF]$/, "") + marker;
  return text.replace(/_x[0-9a-f]{4}_/gi, match => `_x005F_${match.slice(1)}`)
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}
function column(index: number): string {
  let result = "";
  for (let value = index + 1; value; value = Math.floor((value - 1) / 26)) result = String.fromCharCode(65 + (value - 1) % 26) + result;
  return result;
}
/** Excel does not auto-fit merged rows, so a merged note row gets an explicit height for its wrapped lines. */
function noteHeight(note: CustomerCell | undefined, widths: number[]): string {
  const characters = widths.reduce((total, width) => total + width, 0), text = typeof note === "string" ? note : "";
  const lines = text.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / characters)), 0);
  return ` ht="${Math.max(1, lines) * 15 + 3}" customHeight="1"`;
}
/** Include the possible sign and the grouped whole-hours width, including a rounding carry. */
function displayLength(cell: CustomerCell | undefined): number {
  if (typeof cell === "number") return String(cell).length;
  if (typeof cell !== "object" || cell === null) return 0;
  const value = decimal(cell.hours);
  return formatCustomerHours(value.abs().toFixed()).length
    + ((cell.signed && !value.isZero()) || value.isNegative() ? 1 : 0);
}
function columnWidths(rows: CustomerCell[][], headerRow: number, numeric: boolean[]): number[] {
  if (headerRow === 0) return [22, Math.max(70, ...rows.map(row => displayLength(row[1]) + 2))];
  return rows[headerRow]!.map((heading, index) => {
    // Number formats neither wrap nor shrink, so a too-narrow column shows "####": fit the longest value.
    if (numeric[index]) return Math.max(13, ...rows.slice(headerRow + 1).map(row => displayLength(row[index]) + 2));
    if (index === 0) return 46;
    return /before|after|explanation|what changed/i.test(String(heading)) ? 54 : 30;
  });
}
function worksheet(rows: CustomerCell[][], headerRow: number, numericColumns: readonly number[] = [], noteWidth = 0): string {
  // Hour/count headings align right over their right-aligned numbers.
  const numeric = rows[headerRow]!.map((_, index) => numericColumns.includes(index));
  const widths = columnWidths(rows, headerRow, numeric);
  // Merged rows: the table note (row 1), and on Summary every single-cell text row (headline, warnings, notes).
  const merged = rows.map((row, index) => headerRow === 1 ? index === 0 && noteWidth > 1 : row.length === 1 && typeof row[0] === "string");
  const mergeWidth = headerRow === 1 ? noteWidth : widths.length;
  const view = headerRow === 1 ? '<pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A3" sqref="A3"/>' : "";
  const merges = rows.flatMap((_, index) => merged[index] ? [`<mergeCell ref="A${index + 1}:${column(mergeWidth - 1)}${index + 1}"/>`] : []);
  // Keep CT_Worksheet order: properties, views, columns, data, merges, then print settings.
  return `${declaration}<worksheet xmlns="${spreadsheet}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0">${view}</sheetView></sheetViews><cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.map((row, index) => `<row r="${index + 1}"${merged[index] ? noteHeight(row[0], widths.slice(0, mergeWidth)) : ""}>${row.map((cell, col) => {
    const ref = `${column(col)}${index + 1}`;
    const bold = index === headerRow;
    const textStyle = bold ? (headerRow === 1 && numeric[col] ? 4 : 1) : 0;
    if (typeof cell === "object") {
      return `<c r="${ref}" s="${cell.signed ? 3 : 2}"><v>${decimal(cell.hours).toFixed()}</v></c>`;
    }
    if (typeof cell === "number") return `<c r="${ref}" s="${textStyle}"><v>${cell}</v></c>`;
    return `<c r="${ref}" s="${textStyle}" t="inlineStr"><is><t xml:space="preserve">${cellText(cell)}</t></is></c>`;
  }).join("")}</row>`).join("")}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.join("")}</mergeCells>` : ""}<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/><headerFooter><oddFooter>&amp;CPage &amp;P of &amp;N</oddFooter></headerFooter></worksheet>`;
}

function zip(files: Array<{ name: string; text: string }>): Buffer {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name), content = Buffer.from(file.text), data = deflateRawSync(content), checksum = crc32(content);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(8, 8); header.writeUInt16LE(33, 12);
    header.writeUInt32LE(checksum, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(content.length, 22); header.writeUInt16LE(name.length, 26);
    locals.push(header, name, data);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6); directory.writeUInt16LE(8, 10); directory.writeUInt16LE(33, 14);
    directory.writeUInt32LE(checksum, 16); directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(content.length, 24); directory.writeUInt16LE(name.length, 28); directory.writeUInt32LE(offset, 42);
    central.push(directory, name); offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export function customerReportFilename(report: CustomerReport): string {
  const part = (value: string) => [...value.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[.-]+|[.-]+$/g, "")].slice(0, 48).join("") || "report";
  return `${part(report.project.code)}-${part(report.baselineA.versionLabel ?? report.baselineA.name)}-to-${part(report.baselineB.versionLabel ?? report.baselineB.name)}.xlsx`;
}
export function customerReportDisposition(report: CustomerReport): string {
  const filename = customerReportFilename(report);
  const ascii = filename.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^a-zA-Z0-9._-]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

/** A narrow SpreadsheetML export: inline strings only, no formulas or identifier-bearing properties. */
export function renderCustomerReportXlsx(report: CustomerReport): Buffer {
  const baseline = (side: "baselineA" | "baselineB") => { const value = report[side]; return `${value.name}${value.versionLabel ? ` · ${value.versionLabel}` : ""} · ${formatReportUtc(value.createdAt)}`; };
  const summary: CustomerCell[][] = [["Project", `${report.project.code} · ${report.project.name}`], ["Metric", report.metric], ["Baseline A", baseline("baselineA")], ["Baseline B", baseline("baselineB")], ["Generated", formatReportUtc(report.generatedAt)], [report.headline],
    ["Baseline A h", { hours: report.totalA }], ["Baseline B h", { hours: report.totalB }], ["Change h", { hours: report.delta, signed: true }], [customerReportRoundingNote],
    ...(!report.reconciled ? [[customerReportBlockers.unreconciled]] : []), ...(report.directionNote ? [[report.directionNote]] : []), ...report.notes.map(note => [note])];
  const sheetNames: Record<CustomerTable["id"], string> = {
    drivers: "Change by type", structure: "Item changes", reasons: "Reasons", branches: "Branches",
    // Excel sheet names cannot contain "/".
    disciplines: "Departments & Expertise", machines: "Machines", tags: "Tags", workPackages: "Work packages",
  };
  const sheets = [{ name: "Summary", rows: summary, header: 0 }, ...customerReportTables(report).map(table => ({
    name: sheetNames[table.id], rows: [[table.note], table.headings, ...table.rows], header: 1,
    numericColumns: table.numericColumns, noteWidth: table.headings.length,
  }))];
  const files = [
    { name: "[Content_Types].xml", text: `${declaration}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>` },
    { name: "_rels/.rels", text: `${declaration}<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: "xl/workbook.xml", text: `${declaration}<workbook xmlns="${spreadsheet}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets.map((sheet, index) => `<sheet name="${cellText(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets><definedNames>${sheets.flatMap((sheet, index) => sheet.header === 1 ? [`<definedName name="_xlnm.Print_Titles" localSheetId="${index}">${cellText(`'${sheet.name.replaceAll("'", "''")}'!$2:$2`)}</definedName>`] : []).join("")}</definedNames></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", text: `${declaration}<Relationships xmlns="${relationships}">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: "xl/styles.xml", text: `${declaration}<styleSheet xmlns="${spreadsheet}"><numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0"/><numFmt numFmtId="165" formatCode="+#,##0;-#,##0;0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>${[164, 165].map(format => `<xf numFmtId="${format}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>`).join("")}<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="right" vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    ...sheets.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, text: worksheet(sheet.rows, sheet.header, "numericColumns" in sheet ? sheet.numericColumns : undefined, "noteWidth" in sheet ? sheet.noteWidth : 0) })),
  ];
  return zip(files);
}
