import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError } from "@/application/errors";
import { ProjectExportError } from "@/application/project-export-mapping";
import type { ProjectTransferDocument } from "@/contracts/project-transfer";

const { exportProject, getDatabase } = vi.hoisted(() => ({ exportProject: vi.fn(), getDatabase: vi.fn(() => ({})) }));
vi.mock("@/db/client", () => ({ getDatabase }));
vi.mock("@/application/project-export-service", () => ({ ProjectExportService: class { export = exportProject; } }));
import { GET } from "@/app/api/projects/[projectId]/export/route";
const id = "019d835e-1000-7000-8000-000000000001";
const document: ProjectTransferDocument = { format: "scopesigma.project-transfer", formatVersion: "1.8", source: { kind: "EXPORT", changeSequence: 42 }, project: { code: "CELL-7", name: "Synthetic" } };
const read = (projectId = id) => GET(new Request(`http://local/api/projects/${projectId}/export`), { params: Promise.resolve({ projectId }) });

describe("read-only project export GET", () => {
  beforeEach(() => { vi.clearAllMocks(); exportProject.mockResolvedValue({ document, warnings: [] }); });
  it("downloads pretty-printed JSON with safe headers, without an actor", async () => {
    const response = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="CELL-7-seq42.scopesigma.json"');
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-ScopeSigma-Export-Warnings")).toBeNull();
    expect(await response.text()).toBe(JSON.stringify(document, null, 2) + "\n");
    expect(exportProject).toHaveBeenCalledWith(id);
  });
  it("returns 404 for invalid or unknown ids", async () => {
    expect((await read("bad-id")).status).toBe(404);
    expect(getDatabase).not.toHaveBeenCalled(); expect(exportProject).not.toHaveBeenCalled();
    exportProject.mockRejectedValue(new NotFoundError("Project was not found."));
    expect((await read()).status).toBe(404);
  });
  it("includes stable warning codes and RFC 5987 filenames", async () => {
    exportProject.mockResolvedValue({ document: { ...document, project: { ...document.project, code: "Zelle-Ä/7" } }, warnings: ["SIZE_LIMIT_EXCEEDED"] });
    const response = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("X-ScopeSigma-Export-Warnings")).toBe('["SIZE_LIMIT_EXCEEDED"]');
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="Zelle---7-seq42.scopesigma.json"; filename*=UTF-8\'\'Zelle-%C3%84-7-seq42.scopesigma.json');
  });
  it("returns typed 422 errors with item and field and conceals internal errors", async () => {
    exportProject.mockRejectedValueOnce(new ProjectExportError("Scope item", "title", "Too long."));
    const invalid = await read(); expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ error: { code: "PROJECT_EXPORT_INVALID", details: { item: "Scope item", field: "title" } } });
    exportProject.mockRejectedValueOnce(new Error("SQL password"));
    const failed = await read(); expect(failed.status).toBe(500); expect(await failed.text()).not.toContain("password");
    exportProject.mockRejectedValueOnce(Object.assign(new Error("SQL password"), { code: "57P01" }));
    const unavailable = await read();
    expect([unavailable.status, (await unavailable.json()).error]).toEqual([503, expect.objectContaining({ code: "PROJECT_EXPORT_UNAVAILABLE", retryable: true })]);
  });
});
it("records missing-project exports as warning/rejected",async()=>{
 const {diagnostics}=await import("./diagnostics");const warning=vi.spyOn(diagnostics,"warn").mockImplementation(()=>{}), error=vi.spyOn(diagnostics,"error").mockImplementation(()=>{});
 try {expect((await read("invalid")).status).toBe(404);expect(warning).toHaveBeenCalledWith(expect.objectContaining({action:"export.finished",outcome:"rejected"}));expect(error).not.toHaveBeenCalled();}finally{vi.restoreAllMocks();}
});

it("export statement timeout is non-retryable", async () => {
  const { projectExportResponse } = await import("./project-export-http");
  const response = await projectExportResponse("00000000-0000-7000-8000-000000000001", async () => { throw { cause: { code: "57014" } }; });
  expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ error: { code: "DATABASE_TIMEOUT", retryable: false, message: "The export took longer than the server allows. Try again later or ask the operator to check the server." } });
});
