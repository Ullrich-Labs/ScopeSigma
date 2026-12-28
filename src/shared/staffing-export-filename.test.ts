import { describe, expect, it } from "vitest";
import {
  formatStaffingExportUtc,
  staffingExportDate,
  staffingExportDisposition,
  staffingExportDownloadFilename,
  staffingExportFilename,
} from "./staffing-export-filename";

describe("staffing export filenames", () => {
  const exportedAt = "2026-12-03T14:25:09.412Z";

  it("formats the filename as <project-code>-staffing-<yyyy-mm-dd>.xlsx", () => {
    expect(staffingExportDate(exportedAt)).toBe("2026-12-03");
    expect(formatStaffingExportUtc(exportedAt)).toBe("2026-12-03 14:25:09 UTC");
    expect(staffingExportFilename("UNIMA-2026", exportedAt)).toBe("UNIMA-2026-staffing-2026-12-03.xlsx");
  });

  it.each(["CELL-7", "Änderung", "工程", "../CELL/\"7\r\n", "...", "A;B%7"])("safely round-trips the download basename for %s", code => {
    const disposition = staffingExportDisposition(code, exportedAt);
    expect(disposition).not.toMatch(/[\r\n]/);
    expect(disposition).toMatch(/^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
    const downloaded = staffingExportDownloadFilename(disposition);
    expect(downloaded).toMatch(/-staffing-2026-12-03\.xlsx$/);
    expect(downloaded).not.toMatch(/[/\\]/);
  });

  it("strips combining marks from the ASCII fallback while preserving UTF-8 filename*", () => {
    const disposition = staffingExportDisposition("Übung/1", exportedAt);
    expect(disposition).toBe(
      `attachment; filename="Ubung-1-staffing-2026-12-03.xlsx"; filename*=UTF-8''${encodeURIComponent("Übung-1-staffing-2026-12-03.xlsx")}`,
    );
    expect(staffingExportDownloadFilename(disposition)).toBe("Übung-1-staffing-2026-12-03.xlsx");
  });

  it("falls back to the ASCII filename when filename* encoding is malformed", () => {
    expect(staffingExportDownloadFilename('attachment; filename="PROJ-staffing-2026-12-03.xlsx"; filename*=UTF-8\'\'%XX'))
      .toBe("PROJ-staffing-2026-12-03.xlsx");
  });

  it.each([
    null,
    'attachment; filename="../bad-staffing-2026-12-03.xlsx"',
    'attachment; filename=".hidden-staffing-2026-12-03.xlsx"',
    'attachment; filename="PROJ-staffing-2026-12-03.csv"',
    'attachment; filename="PROJ-2026-12-03.xlsx"',
  ])("rejects unexpected download headers (%s)", header => {
    expect(() => staffingExportDownloadFilename(header)).toThrow("valid filename");
  });

  it("rejects invalid export timestamps", () => {
    expect(() => staffingExportFilename("PROJ", "not-a-date")).toThrow(RangeError);
    expect(() => formatStaffingExportUtc("not-a-date")).toThrow(RangeError);
  });
});
