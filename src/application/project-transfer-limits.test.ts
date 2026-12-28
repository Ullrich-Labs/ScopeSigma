import { describe, expect, it } from "vitest";
import { projectTransferExportWarnings } from "@/application/project-transfer-limits";
import { PROJECT_TRANSFER_LIMITS, type ProjectTransferDocument } from "@/contracts/project-transfer";

const fixture = (): ProjectTransferDocument => ({ format: "scopesigma.project-transfer", formatVersion: "1.8",
  project: { code: "工程", name: "Synthetic" }, phases: [{ ref: "engineering", name: "Engineering" }],
  scope: { ref: "root", title: "Root", type: "GROUP", children: [{ ref: "package", title: "Package", type: "WORK_PACKAGE" }] } });
const bytes = (document: ProjectTransferDocument) => new TextEncoder().encode(JSON.stringify(document, null, 2) + "\n").byteLength;

describe("shared import size warnings for export", () => {
  it("uses the published shared limits and warns without blocking a download", () => {
    expect(projectTransferExportWarnings(fixture())).toEqual([]);
    expect(PROJECT_TRANSFER_LIMITS.maxScopeItems).toBeGreaterThanOrEqual(3000);
  });
  it.each(["maxScopeItems", "maxPhases", "maxBytes", "maxDepth"] as const)("warns only above the exact %s boundary", key => {
    const document = fixture(), limits = { maxScopeItems: 2, maxPhases: 1, maxBytes: bytes(document), maxDepth: 2 };
    expect(projectTransferExportWarnings(document, limits)).toEqual([]);
    expect(projectTransferExportWarnings(document, { ...limits, [key]: limits[key] - 1 })).toEqual(["SIZE_LIMIT_EXCEEDED"]);
  });
  it("measures UTF-8 pretty-printed bytes including the final newline", () => {
    const document = fixture(), characters = (JSON.stringify(document, null, 2) + "\n").length;
    expect(bytes(document)).toBeGreaterThan(characters);
    expect(projectTransferExportWarnings(document, { ...PROJECT_TRANSFER_LIMITS, maxBytes: characters })).toEqual(["SIZE_LIMIT_EXCEEDED"]);
  });
  it("checks phase depth independently of scope depth and emits one stable code", () => {
    const document = fixture(); document.phases![0]!.children = [{ ref: "design", name: "Design", children: [{ ref: "detail", name: "Detail" }] }];
    expect(projectTransferExportWarnings(document, { ...PROJECT_TRANSFER_LIMITS, maxDepth: 2 })).toEqual(["SIZE_LIMIT_EXCEEDED"]);
    expect(projectTransferExportWarnings(document, { maxScopeItems: 0, maxPhases: 0, maxBytes: 0, maxDepth: 0 })).toEqual(["SIZE_LIMIT_EXCEEDED"]);
  });
  it("counts absent scope and phase trees as zero", () => {
    const document = fixture(); delete document.scope; delete document.phases;
    expect(projectTransferExportWarnings(document, { maxScopeItems: 0, maxPhases: 0, maxBytes: bytes(document), maxDepth: 0 })).toEqual([]);
  });
});
