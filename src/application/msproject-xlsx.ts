import { contractTypeLabel } from "@/shared/enumerations";
import { PRODUCT_NAME_ASCII } from "@/shared/product-name";
import type { MsProjectRow } from "@/domain/msproject-export/msproject-export";
import { cellText, columnLetter, contentTypes, declaration, documentRelationships, relationships, renderRows, renderWidths, spreadsheet, zip, type CellSpec, type RowSpec } from "@/application/xlsx-writer";

export const MS_PROJECT_SHEET_NAME = "Tasks";

/**
 * Column headers of the MS Project workbook (D-215 / ADR-113). Outline Level, Name, Work, Start, Finish, Actual Work and
 * % Complete use MS Project's own field names, so its Import Wizard matches them; the import map sends the other columns
 * to custom text fields (see the user guide).
 */
export const MS_PROJECT_HEADERS = [
  "Outline Level", "Name", `${PRODUCT_NAME_ASCII} code`, "Department/Expertise", "Contract type", "Phase",
  "Work", "Start", "Finish", "Actual Work", "% Complete", `${PRODUCT_NAME_ASCII} ID`, "Status",
] as const;

const STYLE = { text: 0, header: 1, groupText: 2, date: 3, number: 4, groupNumber: 5 } as const;
const WIDTHS = [14, 48, 16, 24, 16, 28, 12, 12, 12, 12, 12, 40, 26];

function stylesXml(): string {
  return `${declaration}<styleSheet xmlns="${spreadsheet}">`
    + `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
    + `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFF3F8"/><bgColor indexed="64"/></patternFill></fill></fills>`
    + `<borders count="2"><border/><border><left/><right/><top/><bottom style="thin"><color rgb="FFD0D7DE"/></bottom><diagonal/></border></borders>`
    + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
    + `<cellXfs count="6">`
    + `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`
    + `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>`
    + `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>`
    + `<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`
    + `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="right"/></xf>`
    + `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="right"/></xf>`
    + `</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

/** Excel date serial of an ISO calendar date (days since 1899-12-30). */
export function excelDateSerial(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new RangeError("Dates must be ISO calendar dates.");
  return String((Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) - Date.UTC(1899, 11, 30)) / 86_400_000);
}

function rowCells(row: MsProjectRow): CellSpec[] {
  const group = row.kind === "GROUP";
  const text = (value: string | null): CellSpec => value === null || value === "" ? { kind: "blank", style: STYLE.text } : { kind: "text", value, style: group ? STYLE.groupText : STYLE.text };
  const number = (value: string | null): CellSpec => value === null ? { kind: "blank", style: STYLE.number } : { kind: "number", value, style: group ? STYLE.groupNumber : STYLE.number };
  const date = (value: string | null): CellSpec => value === null ? { kind: "blank", style: STYLE.date } : { kind: "number", value: excelDateSerial(value), style: STYLE.date };
  return [
    number(String(row.outlineLevel)), text(row.name), text(row.code), text(row.department),
    text(group ? null : contractTypeLabel(row.contractType)), text(row.phase),
    number(row.workHours), date(row.start), date(row.finish), number(row.actualWorkHours), number(row.percentComplete),
    text(row.id), text(row.status),
  ];
}

/** The MS Project workbook: one `Tasks` sheet with a header row, frozen and filterable, and one row per exported item. */
export function renderMsProjectXlsx(rows: MsProjectRow[]): Buffer {
  const specs: RowSpec[] = [
    { rowNumber: 1, cells: MS_PROJECT_HEADERS.map((value, col) => ({ col, cell: { kind: "text", value, style: STYLE.header } })) },
    ...rows.map((row, index) => ({ rowNumber: index + 2, cells: rowCells(row).map((cell, col) => ({ col, cell })) })),
  ];
  const lastColumn = columnLetter(MS_PROJECT_HEADERS.length - 1);
  const sheet = `${declaration}<worksheet xmlns="${spreadsheet}">`
    + `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + renderWidths(WIDTHS) + renderRows(specs)
    + `<autoFilter ref="A1:${lastColumn}${rows.length + 1}"/></worksheet>`;
  const officeContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const override = (path: string, part: string) => `<Override PartName="/xl/${path}" ContentType="${officeContentType}.${part}+xml"/>`;
  const relation = (id: number, type: string, target: string) => `<Relationship Id="rId${id}" Type="${documentRelationships}/${type}" Target="${target}"/>`;
  const rels = (...entries: string[]) => `${declaration}<Relationships xmlns="${relationships}">${entries.join("")}</Relationships>`;
  return zip([
    { name: "[Content_Types].xml", text: `${declaration}<Types xmlns="${contentTypes}">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + override("workbook.xml", "sheet.main") + override("styles.xml", "styles") + override("worksheets/sheet1.xml", "worksheet") + "</Types>" },
    { name: "_rels/.rels", text: rels(relation(1, "officeDocument", "xl/workbook.xml")) },
    { name: "xl/workbook.xml", text: `${declaration}<workbook xmlns="${spreadsheet}" xmlns:r="${documentRelationships}"><bookViews><workbookView/></bookViews>`
      + `<sheets><sheet name="${cellText(MS_PROJECT_SHEET_NAME)}" sheetId="1" r:id="rId1"/></sheets>`
      + `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">${MS_PROJECT_SHEET_NAME}!$A$1:$${lastColumn}$${rows.length + 1}</definedName></definedNames></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", text: rels(relation(1, "worksheet", "worksheets/sheet1.xml"), relation(2, "styles", "styles.xml")) },
    { name: "xl/styles.xml", text: stylesXml() },
    { name: "xl/worksheets/sheet1.xml", text: sheet },
  ]);
}
