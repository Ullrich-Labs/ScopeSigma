import { describe, expect, it } from "vitest";
import { projectExportDisposition, projectExportDownloadFilename } from "./project-export-filename";

describe("project export filenames", () => {
  it.each(["CELL-7", "Änderung", "工程", "../CELL/\"7\r\n", "...", "A;B%7"])("safely round-trips the download basename for %s", code => {
    const disposition = projectExportDisposition(code, 12);
    expect(disposition).not.toMatch(/[\r\n]/);
    expect(projectExportDownloadFilename(disposition)).toMatch(/-seq12\.scopesigma\.json$/);
    expect(projectExportDownloadFilename(disposition)).not.toMatch(/[/\\]/);
  });
  it("prefers the Unicode name, with a valid fallback for malformed encoding", () => {
    expect(projectExportDownloadFilename(projectExportDisposition("工程", 12))).toBe("工程-seq12.scopesigma.json");
    expect(projectExportDownloadFilename('attachment; filename="ok-seq1.scopesigma.json"; filename*=UTF-8\'\'%XX')).toBe("ok-seq1.scopesigma.json");
  });
  it("accepts the new export suffix and rejects the old download suffix", () => {
    expect(projectExportDownloadFilename('attachment; filename="CELL-seq12.scopesigma.json"')).toBe("CELL-seq12.scopesigma.json");
    expect(() => projectExportDownloadFilename('attachment; filename="CELL-seq12.scopedelta.json"')).toThrow("valid filename");
  });
  it.each([null, 'attachment; filename="../bad-seq1.scopesigma.json"', 'attachment; filename="a.zip"'])("rejects unexpected download headers", header => {
    expect(() => projectExportDownloadFilename(header)).toThrow("valid filename");
  });
});
