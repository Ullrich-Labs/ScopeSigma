import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/application/errors";
import type { ScopeSigmaDatabase } from "@/db/client";

const seed = vi.hoisted(() => vi.fn());
vi.mock("@/application/synthetic-editing-workspace", () => ({ seedEditingWorkspace: seed }));
const { createTourPracticeProject } = await import("@/application/tour-practice-service");

const database = {} as ScopeSigmaDatabase, actor = { userId: "01900000-0000-7000-8000-000000000001", assurance: "LOCAL_UNVERIFIED" as const };
const now = new Date("2026-11-03T12:34:56.000Z");

describe("tour practice project code allocation", () => {
  afterEach(() => seed.mockReset());
  it("retries code collisions reported directly, by application error or nested in a cause, then returns a fresh project", async () => {
    seed.mockRejectedValueOnce({ constraint: "projects_code_unique" })
      .mockRejectedValueOnce(new ApplicationError({ code: "PROJECT_CODE_EXISTS", httpStatus: 409, message: "Taken." }))
      .mockRejectedValueOnce(Object.assign(new Error("Failed query"), { cause: { cause: { constraint: "projects_code_unique" } } }))
      .mockResolvedValueOnce({ projectId: "reused", reused: true })
      .mockResolvedValueOnce({ projectId: "fresh", reused: false });
    const result = await createTourPracticeProject(database, actor, now);
    expect(result.projectId).toBe("fresh");
    const codes = seed.mock.calls.map(call => call[1] as string);
    expect(codes[0]).toBe("TOUR-20261103-123456");
    expect(codes.slice(1).every(code => /^TOUR-20261103-123456-[0-9a-f]{8}$/.test(code))).toBe(true);
    expect(new Set(codes).size).toBe(5);
    expect(result.code).toBe(codes[4]);
    expect(seed.mock.calls[0]![2]).toMatchObject({ actor, hidden: true, baseline: { name: "Tour start" } });
  });
  it("rethrows other failures immediately and gives up with a retryable 503 after eight collisions", async () => {
    const failure = Object.assign(new Error("Failed query"), { cause: { constraint: "projects_name_nonblank" } });
    seed.mockRejectedValueOnce(failure);
    await expect(createTourPracticeProject(database, actor, now)).rejects.toBe(failure);
    expect(seed).toHaveBeenCalledTimes(1);
    seed.mockReset().mockResolvedValue({ projectId: "reused", reused: true });
    await expect(createTourPracticeProject(database, actor, now)).rejects.toMatchObject({ code: "TOUR_CODE_BUSY", httpStatus: 503, retryable: true });
    expect(seed).toHaveBeenCalledTimes(8);
  });
});
