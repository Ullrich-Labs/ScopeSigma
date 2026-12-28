import { decimal } from "@/domain/decimal";
import { NOT_ALLOCATED_COLUMN_ID, type StaffingMatrix, type StaffingMatrixColumn } from "@/domain/staffing/staffing-matrix";
import { cellText, columnLetter, contentTypes, declaration, documentRelationships, relationships, renderRows, renderWidths, spreadsheet, zip, type CellSpec, type RowSpec } from "@/application/xlsx-writer";
import { formatStaffingExportUtc } from "@/shared/staffing-export-filename";
import { staffingPhasePalette, staffingPhasePaletteIndex } from "@/shared/staffing-phase-palette";

const SHEET_NAME = "Staffing";
const RATE_NAME = "ProductiveHoursPerDay";

export interface StaffingWorkbookInput {
  project: { code: string; name: string };
  exportedAt: string;
  matrix: StaffingMatrix;
}

const STYLE = {
  text: 0,
  metaLabel: 1,
  headerLeft: 2,
  headerCenter: 3,
  headerRight: 4,
  dataText: 5,
  dataHours: 6,
  dataFte: 7,
  rowTotalHours: 8,
  rowPeakFte: 9,
  totalsLabel: 10,
  totalsHours: 11,
  totalsFte: 12,
  metaRateInt: 13,
  metaRate1: 14,
  metaRate2: 15,
  dataBlank: 16,
  totalsBlank: 17,
} as const;

const firstTimelineStyle = STYLE.totalsBlank + 1;

function formattedNumberLength(raw: string, decimals: number): number {
  const value = decimal(raw).toDecimalPlaces(decimals);
  const [whole = "0"] = value.abs().toFixed(decimals).split(".");
  const sign = value.isNegative() ? 1 : 0;
  const commas = Math.floor((whole.length - 1) / 3);
  return sign + whole.length + commas + (decimals > 0 ? decimals + 1 : 0);
}

function rateStyle(productiveHoursPerDay: string): number {
  const value = decimal(productiveHoursPerDay);
  if (value.isInteger()) return STYLE.metaRateInt;
  const decimals = value.decimalPlaces();
  return decimals <= 1 ? STYLE.metaRate1 : STYLE.metaRate2;
}

function wrappedHeight(text: string, availableChars: number): number {
  const width = Math.max(12, availableChars);
  const lines = text.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / width)), 0);
  return Math.max(1, lines) * 15 + 4;
}

function stylesXml(): string {
  // OOXML requires fills[0]=none and fills[1]=gray125; borders[0]=empty with child order left,right,top,bottom,diagonal.
  const borderThin = 'style="thin"><color rgb="FFD0D7DE"/>';
  const borderSubtle = 'style="thin"><color rgb="FFE5E9EF"/>';
  const borderTotalTop = 'style="thin"><color rgb="FF8C959F"/>';
  const borderTotalBottom = 'style="double"><color rgb="FF8C959F"/>';
  return `${declaration}<styleSheet xmlns="${spreadsheet}">`
    + `<numFmts count="3">`
    + `<numFmt numFmtId="164" formatCode="#,##0.0"/>`
    + `<numFmt numFmtId="165" formatCode="#,##0.00"/>`
    + `<numFmt numFmtId="166" formatCode="#,##0"/>`
    + `</numFmts>`
    + `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
    + `<fills count="${3 + staffingPhasePalette.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFF3F8"/><bgColor indexed="64"/></patternFill></fill>`
    + staffingPhasePalette.map(({ printArgb }) => `<fill><patternFill patternType="solid"><fgColor rgb="${printArgb}"/><bgColor indexed="64"/></patternFill></fill>`).join("")
    + `</fills>`
    + `<borders count="4">`
    + `<border/>`
    + `<border><left/><right/><top/><bottom ${borderThin}</bottom><diagonal/></border>`
    + `<border><left/><right/><top ${borderTotalTop}</top><bottom ${borderTotalBottom}</bottom><diagonal/></border>`
    + `<border><left/><right/><top/><bottom ${borderSubtle}</bottom><diagonal/></border>`
    + `</borders>`
    + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
    + `<cellXfs count="${firstTimelineStyle + staffingPhasePalette.length}">`
    + `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>`
    + `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>`
    + `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>`
    + `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>`
    + `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" wrapText="1"/></xf>`
    + `<xf numFmtId="0" fontId="0" fillId="0" borderId="3" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>`
    + `<xf numFmtId="164" fontId="0" fillId="0" borderId="3" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>`
    + `<xf numFmtId="165" fontId="0" fillId="0" borderId="3" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>`
    + `<xf numFmtId="164" fontId="1" fillId="0" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>`
    + `<xf numFmtId="165" fontId="1" fillId="0" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>`
    + `<xf numFmtId="0" fontId="1" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>`
    + `<xf numFmtId="164" fontId="1" fillId="2" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>`
    + `<xf numFmtId="165" fontId="1" fillId="2" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>`
    + `<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>`
    + `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>`
    + `<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>`
    + `<xf numFmtId="0" fontId="0" fillId="0" borderId="3" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>`
    + `<xf numFmtId="0" fontId="1" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>`
    + staffingPhasePalette.map((_, index) => `<xf numFmtId="0" fontId="0" fillId="${3 + index}" borderId="0" xfId="0" applyFill="1"/>`).join("")
    + `</cellXfs>`
    + `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>`
    + `</styleSheet>`;
}

function renderDataSheet(matrix: StaffingMatrix, departmentLabels: string[], layout: ColumnLayout[], firstBodyRow: number) {
  const headers = ["Phase code", "Phase name", "Department", "Duration (working days)", "Hours", "FTE", "Productive hours per day"];
  const rows: RowSpec[] = [{
    rowNumber: 1,
    cells: headers.map((value, col) => ({ col, cell: { kind: "text", value, style: STYLE.headerLeft } })),
  }];
  for (const [rowIndex, row] of matrix.rows.entries()) {
    for (const [index, column] of matrix.columns.entries()) {
      const cell = row.cells[index]!;
      const phaseCode = column.kind === "phase" ? column.code : null;
      const workingDays = column.kind === "phase" ? column.workingDays : null;
      const rowNumber = rows.length + 1;
      const staffingHours = `${SHEET_NAME}!$${columnLetter(layout[index]!.hoursCol)}$${firstBodyRow + rowIndex}`;
      rows.push({
        rowNumber,
        cells: [
          { col: 0, cell: phaseCode === null ? { kind: "blank", style: STYLE.dataText } : { kind: "text", value: phaseCode, style: STYLE.dataText } },
          { col: 1, cell: { kind: "text", value: column.name, style: STYLE.dataText } },
          { col: 2, cell: { kind: "text", value: departmentLabels[rowIndex]!, style: STYLE.dataText } },
          { col: 3, cell: workingDays === null ? { kind: "blank", style: STYLE.dataBlank } : { kind: "number", value: String(workingDays), style: STYLE.metaRateInt } },
          { col: 4, cell: { kind: "formula", formula: staffingHours, result: cell.hours, style: STYLE.dataHours } },
          { col: 5, cell: fteFormula(`E${rowNumber}`, `D${rowNumber}`, `G${rowNumber}`, cell.fte) },
          { col: 6, cell: { kind: "formula", formula: RATE_NAME, result: matrix.productiveHoursPerDay, style: rateStyle(matrix.productiveHoursPerDay) } },
        ],
      });
    }
  }

  const ref = `A1:G${rows.length}`;
  const hasData = rows.length > 1;
  if (hasData) {
    const lastDataRow = rows.length;
    rows.push({ rowNumber: lastDataRow + 2, cells: [
      { col: 0, cell: { kind: "text", value: "Total hours", style: STYLE.totalsLabel } },
      { col: 4, cell: { kind: "formula", formula: `SUM(E2:E${lastDataRow})`, result: matrix.grandTotalHours, style: STYLE.totalsHours } },
    ] });
  }
  return {
    name: "Data",
    xml: `${declaration}<worksheet xmlns="${spreadsheet}" xmlns:r="${documentRelationships}">`
      + renderWidths([16, 32, 32, 25, 22, 22, 25]) + renderRows(rows)
      + (hasData ? '<tableParts count="1"><tablePart r:id="rId1"/></tableParts>' : "") + "</worksheet>",
    // Excel rejects a table with a header and no data rows.
    tableXml: hasData ? `${declaration}<table xmlns="${spreadsheet}" id="1" name="StaffingData" displayName="StaffingData" ref="${ref}" totalsRowShown="0">`
      + `<autoFilter ref="${ref}"/><tableColumns count="${headers.length}">`
      + headers.map((name, index) => `<tableColumn id="${index + 1}" name="${cellText(name)}"/>`).join("")
      + '</tableColumns><tableStyleInfo name="TableStyleMedium2" showRowStripes="1"/></table>' : undefined,
  };
}

function monthIndex(date: string): number {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

function monthLabel(index: number): string {
  const year = String(Math.floor(index / 12)).padStart(4, "0");
  const month = String(index % 12 + 1).padStart(2, "0");
  return `${year}-${month}`;
}

function renderTimelineSheet(matrix: StaffingMatrix): string {
  let firstMonth = Infinity;
  let lastMonth = -Infinity;
  const phases = matrix.columns.filter(column => column.kind === "phase").map(phase => {
    const dates = phase.workingDays !== null && phase.startDate && phase.finishDate
      ? { start: monthIndex(phase.startDate), finish: monthIndex(phase.finishDate) }
      : null;
    if (dates) {
      firstMonth = Math.min(firstMonth, dates.start);
      lastMonth = Math.max(lastMonth, dates.finish);
    }
    return { name: phase.name, dates };
  });

  // Excel has 16,384 columns. Keep the workbook usable if dates exceed that,
  // including the phase label column, instead of writing an invalid worksheet.
  const monthCount = Math.max(0, lastMonth - firstMonth + 1);
  const fits = monthCount <= 16_383;
  const monthHeaders = fits
    ? Array.from({ length: monthCount }, (_, index) => monthLabel(firstMonth + index))
    : ["Date range exceeds Excel’s column limit."];
  const widths = [36, ...monthHeaders.map(() => fits ? 11 : 44)];
  const rows: RowSpec[] = [{
    rowNumber: 1,
    cells: ["Phase", ...monthHeaders].map((value, col) => ({
      col, cell: { kind: "text", value, style: col === 0 ? STYLE.headerLeft : STYLE.headerCenter },
    })),
  }];
  for (const [index, { name, dates }] of phases.entries()) {
    const cells: RowSpec["cells"] = [{ col: 0, cell: { kind: "text", value: name, style: STYLE.dataText } }];
    if (fits && dates) {
      const style = firstTimelineStyle + staffingPhasePaletteIndex(index);
      for (let month = dates.start; month <= dates.finish; month++) {
        cells.push({ col: month - firstMonth + 1, cell: { kind: "blank", style } });
      }
    }
    rows.push({ rowNumber: index + 2, height: wrappedHeight(name, widths[0]!), cells });
  }

  return `${declaration}<worksheet xmlns="${spreadsheet}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>`
    + renderWidths(widths) + renderRows(rows)
    + '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
    + '<pageSetup paperSize="8" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>';
}

function packageWorkbook(sheets: Array<{ name: string; xml: string; tableXml?: string }>, staffingPrintTitles: string): Buffer {
  const sheetParts = sheets.map((sheet, index) => ({ ...sheet, id: index + 1, path: `worksheets/sheet${index + 1}.xml` }));
  const tableSheet = sheetParts.find(sheet => sheet.tableXml !== undefined);
  const officeContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const override = (path: string, part: string) => `<Override PartName="/xl/${path}" ContentType="${officeContentType}.${part}+xml"/>`;
  const relation = (id: number, type: string, target: string) =>
    `<Relationship Id="rId${id}" Type="${documentRelationships}/${type}" Target="${target}"/>`;
  const rels = (...entries: string[]) => `${declaration}<Relationships xmlns="${relationships}">${entries.join("")}</Relationships>`;
  return zip([
    {
      name: "[Content_Types].xml",
      text: `${declaration}<Types xmlns="${contentTypes}">`
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
        + override("workbook.xml", "sheet.main") + override("styles.xml", "styles")
        + sheetParts.map(sheet => override(sheet.path, "worksheet")).join("")
        + (tableSheet ? override("tables/table1.xml", "table") : "") + "</Types>",
    },
    { name: "_rels/.rels", text: rels(relation(1, "officeDocument", "xl/workbook.xml")) },
    {
      name: "xl/workbook.xml",
      text: `${declaration}<workbook xmlns="${spreadsheet}" xmlns:r="${documentRelationships}"><bookViews><workbookView/></bookViews><sheets>`
        + sheetParts.map(sheet => `<sheet name="${cellText(sheet.name)}" sheetId="${sheet.id}" r:id="rId${sheet.id}"/>`).join("")
        + `</sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">${cellText(staffingPrintTitles)}</definedName><definedName name="${RATE_NAME}">${SHEET_NAME}!$B$3</definedName></definedNames><calcPr calcMode="auto"/></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      text: rels(...sheetParts.map(sheet => relation(sheet.id, "worksheet", sheet.path)), relation(sheets.length + 1, "styles", "styles.xml")),
    },
    { name: "xl/styles.xml", text: stylesXml() },
    ...sheetParts.map(sheet => ({ name: `xl/${sheet.path}`, text: sheet.xml })),
    ...(tableSheet?.tableXml === undefined ? [] : [
      { name: `xl/worksheets/_rels/sheet${tableSheet.id}.xml.rels`, text: rels(relation(1, "table", "../tables/table1.xml")) },
      { name: "xl/tables/table1.xml", text: tableSheet.tableXml },
    ]),
  ]);
}

interface ColumnLayout {
  sourceIndex: number;
  column: StaffingMatrixColumn;
  hoursCol: number;
  fteCol: number | null;
}

function fteFormula(hours: string, days: string, rate: string, result: string | null): CellSpec {
  return { kind: "formula", formula: `IFERROR(${hours}/(${days}*${rate}),"—")`, result, style: STYLE.dataFte };
}

/**
 * Generates the Staffing matrix, pivot-ready Data table, and printable Timeline
 * from the same domain output using SpreadsheetML.
 */
export function renderStaffingXlsx({ project, exportedAt, matrix }: StaffingWorkbookInput): Buffer {
  const layout: ColumnLayout[] = [];
  let nextCol = 1; // Column 0 is Department/Expertise.
  for (let index = 0; index < matrix.columns.length; index++) {
    const column = matrix.columns[index]!;
    if (column.kind === "phase") {
      layout.push({ sourceIndex: index, column, hoursCol: nextCol, fteCol: nextCol + 1 });
      nextCol += 2;
    } else {
      layout.push({ sourceIndex: index, column, hoursCol: nextCol, fteCol: null });
      nextCol += 1;
    }
  }
  const totalHoursCol = nextCol;
  const peakFteCol = nextCol + 1;
  const totalCols = nextCol + 2;
  const lastColLetter = columnLetter(totalCols - 1);

  const unallocatedNote = matrix.columns.some(column => column.id === NOT_ALLOCATED_COLUMN_ID)
    ? "Included in Total hours. Unallocated hours have no FTE."
    : null;

  // Compute column widths first so wrapped header/note row heights fit cleanly and numbers never show ####.
  const widths = Array<number>(totalCols).fill(12);
  const departmentLabels = matrix.rows.map(row => `${row.name}${row.retired ? " (Retired)" : ""}`);
  widths[0] = Math.min(46, Math.max(30, ...departmentLabels.map(label => label.length + 3)));

  for (const entry of layout) {
    const hourValues = [
      ...matrix.rows.map(row => row.cells[entry.sourceIndex]!.hours),
      matrix.columnTotals[entry.sourceIndex]!.hours,
    ];
    const minHoursWidth = entry.column.kind === "not-allocated" ? 16 : 12;
    widths[entry.hoursCol] = Math.max(minHoursWidth, ...hourValues.map(value => formattedNumberLength(value, 1) + 2));
    if (entry.fteCol !== null) {
      const fteValues = [
        ...matrix.rows.map(row => row.cells[entry.sourceIndex]!.fte),
        matrix.columnTotals[entry.sourceIndex]!.fte,
      ].filter((value): value is string => value !== null);
      widths[entry.fteCol] = Math.max(10, ...fteValues.map(value => formattedNumberLength(value, 2) + 2));
    }
  }
  widths[totalHoursCol] = Math.max(
    14,
    ...matrix.rows.map(row => formattedNumberLength(row.totalHours, 1) + 2),
    formattedNumberLength(matrix.grandTotalHours, 1) + 2,
  );
  const peakValues = matrix.rows.map(row => row.peakFte?.fte).filter((value): value is string => value !== undefined);
  widths[peakFteCol] = Math.max(12, ...peakValues.map(value => formattedNumberLength(value, 2) + 2));

  const valueSpanWidth = widths.slice(1).reduce((sum, width) => sum + width, 0);
  const rows: RowSpec[] = [];
  const merges: string[] = [];

  // Header block: Project, Exported, Productive hours per FTE day, optional Unallocated hours note.
  const projectLabel = `${project.code} · ${project.name}`;
  rows.push({
    rowNumber: 1,
    height: wrappedHeight(projectLabel, valueSpanWidth),
    cells: [
      { col: 0, cell: { kind: "text", value: "Project", style: STYLE.metaLabel } },
      { col: 1, cell: { kind: "text", value: projectLabel, style: STYLE.text } },
    ],
  });
  merges.push(`B1:${lastColLetter}1`);

  rows.push({
    rowNumber: 2,
    cells: [
      { col: 0, cell: { kind: "text", value: "Exported", style: STYLE.metaLabel } },
      { col: 1, cell: { kind: "text", value: formatStaffingExportUtc(exportedAt), style: STYLE.text } },
    ],
  });
  merges.push(`B2:${lastColLetter}2`);

  rows.push({
    rowNumber: 3,
    cells: [
      { col: 0, cell: { kind: "text", value: "Productive hours per FTE day", style: STYLE.metaLabel } },
      { col: 1, cell: { kind: "number", value: matrix.productiveHoursPerDay, style: rateStyle(matrix.productiveHoursPerDay) } },
      { col: 2, cell: { kind: "text", value: "h", style: STYLE.text } },
    ],
  });

  let nextRow = 4;
  if (unallocatedNote) {
    rows.push({
      rowNumber: nextRow,
      height: wrappedHeight(unallocatedNote, valueSpanWidth),
      cells: [
        { col: 0, cell: { kind: "text", value: "Unallocated hours", style: STYLE.metaLabel } },
        { col: 1, cell: { kind: "text", value: unallocatedNote, style: STYLE.text } },
      ],
    });
    merges.push(`B${nextRow}:${lastColLetter}${nextRow}`);
    nextRow++;
  }

  // Blank separator row before the table.
  const headerTopRow = nextRow + 1;
  const phaseCodeRow = headerTopRow + 1;
  const durationRow = headerTopRow + 2;
  const headerSubRow = headerTopRow + 3;

  // Phase names, codes and durations span each Hours/FTE pair.
  const topCells: RowSpec["cells"] = [{ col: 0, cell: { kind: "text", value: "Department/Expertise", style: STYLE.headerLeft } }];
  const subCells: RowSpec["cells"] = [{ col: 0, cell: { kind: "blank", style: STYLE.headerLeft } }];
  const codeCells: RowSpec["cells"] = [{ col: 0, cell: { kind: "text", value: "Phase code", style: STYLE.headerLeft } }];
  const durationCells: RowSpec["cells"] = [{ col: 0, cell: { kind: "text", value: "Working days", style: STYLE.headerLeft } }];

  let headerTopHeight = 32;
  for (const entry of layout) {
    if (entry.column.kind === "phase" && entry.fteCol !== null) {
      const phase = entry.column;
      const pairWidth = widths[entry.hoursCol]! + widths[entry.fteCol]!;
      headerTopHeight = Math.max(headerTopHeight, wrappedHeight(phase.name, pairWidth));
      topCells.push(
        { col: entry.hoursCol, cell: { kind: "text", value: phase.name, style: STYLE.headerCenter } },
        { col: entry.fteCol, cell: { kind: "blank", style: STYLE.headerCenter } },
      );
      codeCells.push({
        col: entry.hoursCol,
        cell: phase.code === null ? { kind: "blank", style: STYLE.headerCenter } : { kind: "text", value: phase.code, style: STYLE.headerCenter },
      });
      durationCells.push({
        col: entry.hoursCol,
        cell: phase.workingDays === null
          ? { kind: "blank", style: STYLE.headerCenter }
          : { kind: "number", value: String(phase.workingDays), style: STYLE.headerCenter },
      });
      const start = columnLetter(entry.hoursCol);
      const end = columnLetter(entry.fteCol);
      for (const row of [headerTopRow, phaseCodeRow, durationRow]) merges.push(`${start}${row}:${end}${row}`);
      subCells.push(
        { col: entry.hoursCol, cell: { kind: "text", value: "Hours", style: STYLE.headerRight } },
        { col: entry.fteCol, cell: { kind: "text", value: "FTE", style: STYLE.headerRight } },
      );
    } else {
      headerTopHeight = Math.max(headerTopHeight, wrappedHeight(entry.column.name, widths[entry.hoursCol]!));
      topCells.push({ col: entry.hoursCol, cell: { kind: "text", value: entry.column.name, style: STYLE.headerCenter } });
      const gap = { col: entry.hoursCol, cell: { kind: "blank", style: STYLE.headerCenter } } as const;
      codeCells.push(gap);
      durationCells.push(gap);
      subCells.push({ col: entry.hoursCol, cell: { kind: "text", value: "Hours", style: STYLE.headerRight } });
    }
  }

  topCells.push(
    { col: totalHoursCol, cell: { kind: "text", value: "Total hours", style: STYLE.headerRight } },
    { col: peakFteCol, cell: { kind: "text", value: "Peak FTE", style: STYLE.headerRight } },
  );
  subCells.push(
    { col: totalHoursCol, cell: { kind: "blank", style: STYLE.headerRight } },
    { col: peakFteCol, cell: { kind: "blank", style: STYLE.headerRight } },
  );
  merges.push(
    `${columnLetter(totalHoursCol)}${headerTopRow}:${columnLetter(totalHoursCol)}${headerSubRow}`,
    `${columnLetter(peakFteCol)}${headerTopRow}:${columnLetter(peakFteCol)}${headerSubRow}`,
  );

  rows.push({ rowNumber: headerTopRow, height: headerTopHeight, cells: topCells });
  rows.push({ rowNumber: phaseCodeRow, hidden: true, cells: codeCells });
  rows.push({ rowNumber: durationRow, height: 20, cells: durationCells });
  rows.push({ rowNumber: headerSubRow, height: 20, cells: subCells });

  // Department rows.
  const firstBodyRow = headerSubRow + 1;
  const hoursLetters = layout.map(entry => columnLetter(entry.hoursCol));
  const fteLetters = layout.flatMap(entry => entry.fteCol === null ? [] : [columnLetter(entry.fteCol)]);
  let rowNumber = firstBodyRow;
  for (let rowIndex = 0; rowIndex < matrix.rows.length; rowIndex++) {
    const row = matrix.rows[rowIndex]!;
    const cells: RowSpec["cells"] = [{ col: 0, cell: { kind: "text", value: departmentLabels[rowIndex]!, style: STYLE.dataText } }];
    for (const entry of layout) {
      const cell = row.cells[entry.sourceIndex]!;
      cells.push({ col: entry.hoursCol, cell: { kind: "number", value: cell.hours, style: STYLE.dataHours } });
      if (entry.fteCol !== null) {
        cells.push({
          col: entry.fteCol,
          cell: fteFormula(`${hoursLetters[entry.sourceIndex]}${rowNumber}`, `${hoursLetters[entry.sourceIndex]}$${durationRow}`, RATE_NAME, cell.fte),
        });
      }
    }
    const hoursRefs = hoursLetters.map(letter => `${letter}${rowNumber}`);
    const fteRefs = fteLetters.map(letter => `${letter}${rowNumber}`);
    const lastPhaseCol = columnLetter(Math.max(1, totalHoursCol - 1));
    const rowRange = `B${rowNumber}:${lastPhaseCol}${rowNumber}`;
    const headerRange = `B$${headerSubRow}:${lastPhaseCol}$${headerSubRow}`;
    // Excel limits SUM and MAX to 255 arguments per call.
    const rowTotal = hoursRefs.length <= 255 ? `SUM(${hoursRefs.join(",") || "0"})`
      : `SUMIF(${headerRange},"Hours",${rowRange})`;
    const peak = fteRefs.length <= 255 ? `MAX(${fteRefs.join(",") || "0"})`
      : `_xlfn.MAXIFS(${rowRange},${headerRange},"FTE")`;
    cells.push({ col: totalHoursCol, cell: { kind: "formula", formula: rowTotal, result: row.totalHours, style: STYLE.rowTotalHours } });
    cells.push({
      col: peakFteCol,
      cell: { kind: "formula", formula: `IF(${peak}>0,${peak},"—")`, result: row.peakFte?.fte ?? null, style: STYLE.rowPeakFte },
    });
    rows.push({ rowNumber, cells });
    rowNumber++;
  }

  // Totals row (Phase total). FTE is never summed across phases, so Peak FTE stays blank.
  const totalsCells: RowSpec["cells"] = [{ col: 0, cell: { kind: "text", value: "Phase total", style: STYLE.totalsLabel } }];
  const columnRange = (col: number) => `${columnLetter(col)}${firstBodyRow}:${columnLetter(col)}${rowNumber - 1}`;
  const hasBody = rowNumber > firstBodyRow;
  const columnSum = (col: number) => `SUM(${hasBody ? columnRange(col) : "0"})`;
  for (const entry of layout) {
    const total = matrix.columnTotals[entry.sourceIndex]!;
    totalsCells.push({ col: entry.hoursCol, cell: { kind: "formula", formula: columnSum(entry.hoursCol), result: total.hours, style: STYLE.totalsHours } });
    if (entry.fteCol !== null) {
      const formula = hasBody
        ? `IF(COUNT(${columnRange(entry.fteCol)})=0,"—",${columnSum(entry.fteCol)})`
        : `IFERROR(SUM(0)/(${hoursLetters[entry.sourceIndex]}$${durationRow}*${RATE_NAME}),"—")`;
      totalsCells.push({ col: entry.fteCol, cell: { kind: "formula", formula, result: total.fte, style: STYLE.totalsFte } });
    }
  }
  totalsCells.push(
    { col: totalHoursCol, cell: { kind: "formula", formula: columnSum(totalHoursCol), result: matrix.grandTotalHours, style: STYLE.totalsHours } },
    { col: peakFteCol, cell: { kind: "blank", style: STYLE.totalsBlank } },
  );
  rows.push({ rowNumber, cells: totalsCells });

  const freezePane = `<pane xSplit="1" ySplit="${headerSubRow}" topLeftCell="B${firstBodyRow}" activePane="bottomRight" state="frozen"/>`
    + `<selection pane="topRight" activeCell="B1" sqref="B1"/>`
    + `<selection pane="bottomLeft" activeCell="A${firstBodyRow}" sqref="A${firstBodyRow}"/>`
    + `<selection pane="bottomRight" activeCell="B${firstBodyRow}" sqref="B${firstBodyRow}"/>`;

  // Keep strict CT_Worksheet child order: sheetPr, sheetViews, cols, sheetData, mergeCells, pageMargins, pageSetup, headerFooter.
  const worksheetXml = `${declaration}<worksheet xmlns="${spreadsheet}">`
    + `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>`
    + `<sheetViews><sheetView workbookViewId="0">${freezePane}</sheetView></sheetViews>`
    + `${renderWidths(widths)}`
    + `${renderRows(rows)}`
    + `<mergeCells count="${merges.length}">${merges.map(ref => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>`
    + `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>`
    + `<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>`
    + `<headerFooter><oddFooter>&amp;CPage &amp;P of &amp;N</oddFooter></headerFooter>`
    + `</worksheet>`;

  return packageWorkbook(
    [
      { name: SHEET_NAME, xml: worksheetXml },
      renderDataSheet(matrix, departmentLabels, layout, firstBodyRow),
      { name: "Timeline", xml: renderTimelineSheet(matrix) },
    ],
    `'${SHEET_NAME}'!$${headerTopRow}:$${headerSubRow}`,
  );
}
