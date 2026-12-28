import { crc32, deflateRawSync } from "node:zlib";
import { decimal } from "@/domain/decimal";

/**
 * Dependency-free SpreadsheetML primitives shared by the Staffing export (ADR-110) and the MS Project export
 * (D-215 / ADR-113): escaping, cell rendering and the zip container.
 */
export const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
export const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
export const relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
export const documentRelationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const contentTypes = "http://schemas.openxmlformats.org/package/2006/content-types";

export type CellSpec =
  | { kind: "text"; value: string; style: number }
  | { kind: "number"; value: string; style: number }
  | { kind: "blank"; style: number }
  | { kind: "formula"; formula: string; result: string | null; style: number };

export interface RowSpec {
  rowNumber: number;
  height?: number;
  hidden?: boolean;
  cells: Array<{ col: number; cell: CellSpec }>;
}

/** Excel counts UTF-16 units. Truncation and cleaning must not leave a lone surrogate. */
export function cellText(value: string): string {
  let text = [...value].filter(char => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(char)).join("");
  const marker = "… [truncated]";
  if (text.length > 32767) text = text.slice(0, 32767 - marker.length).replace(/[\uD800-\uDBFF]$/, "") + marker;
  return text.replace(/_x[0-9a-f]{4}_/gi, match => `_x005F_${match.slice(1)}`)
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

export function columnLetter(index: number): string {
  let result = "";
  for (let value = index + 1; value; value = Math.floor((value - 1) / 26)) result = String.fromCharCode(65 + (value - 1) % 26) + result;
  return result;
}

/** Serialize all available digits. Excel applies its own numeric precision when opening the workbook. */
export function numericValue(raw: string): string {
  const value = decimal(raw);
  if (!value.isFinite()) throw new RangeError("Numeric cell value must be finite.");
  return value.toFixed();
}

export function zip(files: Array<{ name: string; text: string }>): Buffer {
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

export function renderCell(col: number, rowNumber: number, cell: CellSpec): string {
  const ref = `${columnLetter(col)}${rowNumber}`;
  if (cell.kind === "blank") return `<c r="${ref}" s="${cell.style}"/>`;
  if (cell.kind === "number") return `<c r="${ref}" s="${cell.style}"><v>${numericValue(cell.value)}</v></c>`;
  if (cell.kind === "formula") {
    const type = cell.result === null ? ' t="str"' : "";
    const value = cell.result === null ? "—" : numericValue(cell.result);
    return `<c r="${ref}" s="${cell.style}"${type}><f>${cellText(cell.formula)}</f><v>${value}</v></c>`;
  }
  return `<c r="${ref}" s="${cell.style}" t="inlineStr"><is><t xml:space="preserve">${cellText(cell.value)}</t></is></c>`;
}

export function renderWidths(widths: number[]): string {
  return `<cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("")}</cols>`;
}

export function renderRows(rows: RowSpec[]): string {
  return "<sheetData>" + rows.map(row => {
    const height = row.height ? ` ht="${row.height}" customHeight="1"` : "";
    const hidden = row.hidden ? ' hidden="1"' : "";
    return `<row r="${row.rowNumber}"${height}${hidden}>${row.cells.map(({ col, cell }) => renderCell(col, row.rowNumber, cell)).join("")}</row>`;
  }).join("") + "</sheetData>";
}
