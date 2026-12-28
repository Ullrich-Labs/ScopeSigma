import { RELEASE_LABEL } from "@/shared/about-format";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAboutDetails, readAppliedMigration } from "./about-service";
import { getDatabasePool } from "@/db/client";

vi.mock("@/db/client", () => ({ getDatabasePool: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const runtime = { serverStartedAt: "2026-10-30T12:00:00.000Z", nodeVersion: "v24.13.0", nextVersion: "16.4.1" };
const migration = { status: "available" as const, appliedCount: 12, latestId: 14, latestCreatedAt: "2026-10-30T11:00:00.000Z" };

describe("About application service", () => {
  it("returns recorded build identity and migration read through the application pool", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ applied_count: 12, id: 14, created_at: "1793361600000" }] });
    vi.mocked(getDatabasePool).mockReturnValue({ query } as unknown as ReturnType<typeof getDatabasePool>);
    const details = await getAboutDetails({ SOURCE_REVISION: "ebe0f21c368a13288aa3ff3d14117153d1be07b1", SOURCE_DIRTY: "false",
      SOURCE_COMMITTED_AT: "2026-10-30T13:00:00+01:00" }, { ...runtime, readMigration: readAppliedMigration });
    expect(details).toEqual({ ...runtime, releaseLabel: RELEASE_LABEL, sourceRevision: "ebe0f21c368a13288aa3ff3d14117153d1be07b1",
      sourceRevisionShort: "ebe0f21", sourceDirty: "false", sourceCommittedAt: "2026-10-30T13:00:00+01:00",
      migration: { ...migration, latestCreatedAt: "2026-10-30T12:00:00.000Z" } });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0]).toMatchObject({ text: expect.stringContaining("drizzle.__drizzle_migrations"), query_timeout: 5_000 });
  });

  it("preserves build fields and hides DB errors when the read fails", async () => {
    const details = await getAboutDetails({ SOURCE_REVISION: "ebe0f21c368a13288aa3ff3d14117153d1be07b1", SOURCE_DIRTY: "true",
      SOURCE_COMMITTED_AT: "invalid" }, { ...runtime, readMigration: vi.fn().mockRejectedValue(new Error("private connection detail")) });
    expect(details).toMatchObject({ ...runtime, releaseLabel: RELEASE_LABEL, sourceRevisionShort: "ebe0f21", sourceDirty: "true",
      sourceCommittedAt: "INVALID", migration: { status: "unavailable", appliedCount: null, latestId: null, latestCreatedAt: "UNKNOWN" } });
    expect(JSON.stringify(details)).not.toContain("private");
  });

  it("handles absent database configuration and absent metadata without failing the endpoint", async () => {
    vi.mocked(getDatabasePool).mockImplementation(() => { throw new Error("DATABASE_URL missing"); });
    const details = await getAboutDetails({}, { ...runtime, readMigration: readAppliedMigration });
    expect(details).toMatchObject({ sourceRevision: "UNRECORDED", sourceRevisionShort: "UNRECORDED", sourceDirty: "UNKNOWN",
      sourceCommittedAt: "UNRECORDED", migration: { status: "unavailable" } });
  });

  it("uses truthful empty-journal and runtime-version fallbacks", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ applied_count: 0, id: null, created_at: null }] });
    vi.mocked(getDatabasePool).mockReturnValue({ query } as unknown as ReturnType<typeof getDatabasePool>);
    const details = await getAboutDetails({}, { serverStartedAt: "", nodeVersion: "", nextVersion: "", readMigration: readAppliedMigration });
    expect(details).toMatchObject({ serverStartedAt: "UNKNOWN", nodeVersion: "UNKNOWN", nextVersion: "UNKNOWN",
      migration: { status: "available", appliedCount: 0, latestId: null, latestCreatedAt: "UNKNOWN" } });
  });
});
