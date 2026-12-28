import { describe, expect, it, vi } from "vitest";
import type { ScopeSigmaDatabase } from "@/db/client";
import { transferFixture, transferWorkPackage } from "@/domain/project-transfer/fixtures";
import { ProjectImportService } from "./project-import-service";

describe("duplicate project-code preview within the issue allowance", () => {
  it.each([499, 600])("keeps the first errors and drops the last non-marker error from %s errors", async count => {
    const doc = transferFixture();
    doc.scope!.children = Array.from({ length: count }, (_, i) => ({ ...transferWorkPackage(`w-${i}`), tags: [{ category: "Missing", name: "Unknown" }] }));
    const content = JSON.stringify(doc);
    const from = vi.fn().mockResolvedValue([]);
    const database = { select: vi.fn().mockReturnValue({ from }) } as unknown as ScopeSigmaDatabase;
    const service = new ProjectImportService(database);
    const before = await service.preview({ content });
    expect(before.warnings).toEqual([]);
    const errors = before.errors.filter(issue => issue.id !== "E13:/issues");
    expect(errors).toHaveLength(499);
    expect(before.truncatedIssueCount).toBe(count - 499);
    from.mockResolvedValue([{ code: doc.project.code }]);

    const preview = await service.preview({ content });
    expect(preview.warnings).toEqual([]);
    expect(preview.errors.filter(issue => !["E13:/issues", "E2:/project/code"].includes(issue.id))).toEqual(errors.slice(0, -1));
    expect(preview.errors.map(issue => issue.id)).not.toContain(errors.at(-1)!.id);
    expect(preview.errors.map(issue => issue.id)).toContain("E2:/project/code");
    expect(preview.errors.filter(issue => issue.id === "E13:/issues")).toHaveLength(count > 499 ? 1 : 0);
    expect(preview.errors.length).toBe(count > 499 ? 500 : 499);
    expect(preview.truncatedIssueCount).toBe(before.truncatedIssueCount + 1);
  });
});
