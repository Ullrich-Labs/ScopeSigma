import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError } from "@/application/errors";
import { buildStaffingMatrix } from "@/domain/staffing/staffing-matrix";

const { readStaffingExport, getDatabase } = vi.hoisted(() => ({
  readStaffingExport: vi.fn(),
  getDatabase: vi.fn(() => ({})),
}));

vi.mock("@/db/client", () => ({ getDatabase }));
vi.mock("@/application/staffing-service", () => ({ readStaffingExport }));

import { GET } from "@/app/api/projects/[projectId]/staffing/xlsx/route";

const projectId = "019d835e-1000-7000-8000-000000000001";
const read = (id = projectId) =>
  GET(new Request(`http://local/api/projects/${id}/staffing/xlsx`), { params: Promise.resolve({ projectId: id }) });

const sampleMatrix = () =>
  buildStaffingMatrix({
    productiveHoursPerDay: "7.1",
    departments: [{ id: "eng", name: "Engineering", retired: false }],
    phases: [{ id: "design", name: "Design", code: "P1", startDate: "2026-01-05", finishDate: "2026-01-16" }],
    workPackages: [{
      id: "wp1",
      code: "WP-1",
      title: "Work 1",
      departmentId: "eng",
      retired: false,
      expectedEffortHours: "71",
      allocations: [{ phaseId: "design", hours: "71", metric: "EXPECTED" }],
    }],
  });

describe("read-only staffing Excel export GET", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T15:30:00Z"));
    readStaffingExport.mockResolvedValue({
      project: { code: "UNIMA-26", name: "Assembly Line" },
      sequence: 12,
      matrix: sampleMatrix(),
      settingRevisionId: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("downloads a valid .xlsx workbook with <project-code>-staffing-<yyyy-mm-dd>.xlsx headers", async () => {
    const response = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(response.headers.get("Content-Disposition")).toBe(
      'attachment; filename="UNIMA-26-staffing-2026-12-03.xlsx"; filename*=UTF-8\'\'UNIMA-26-staffing-2026-12-03.xlsx',
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const bytes = Buffer.from(await response.arrayBuffer());
    // ZIP local file header magic bytes ("PK\x03\x04").
    expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
    expect(readStaffingExport).toHaveBeenCalledWith({}, projectId);
  });

  it("returns 400 for an invalid project ID and 404 for an unknown project", async () => {
    const invalid = await read("not-a-uuid");
    expect(invalid.status).toBe(400);
    expect(getDatabase).not.toHaveBeenCalled();

    readStaffingExport.mockRejectedValueOnce(new NotFoundError("Project was not found."));
    const missing = await read();
    expect(missing.status).toBe(404);
  });

  it("conceals internal database errors and reports retryable 503 on transient outage", async () => {
    readStaffingExport.mockRejectedValueOnce(Object.assign(new Error("secret-db-password"), { code: "57P01" }));
    const unavailable = await read();
    expect(unavailable.status).toBe(503);
    const body = await unavailable.json();
    expect(JSON.stringify(body)).not.toContain("secret-db-password");
    expect(body.error).toMatchObject({ code: "WORKSPACE_UNAVAILABLE", retryable: true });
  });
});
