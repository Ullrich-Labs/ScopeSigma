import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { requestActor } from "@/application/request-actor";
import { BaselineQueries } from "@/application/baseline-queries";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { EditingQueries } from "@/application/editing-queries";
import { ProjectService } from "@/application/project-service";
import { createTourPracticeProject } from "@/application/tour-practice-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { describeWithDatabase } from "../../tests/helpers/database-test";

const databaseDescribe = describeWithDatabase();
databaseDescribe("guided tour practice service", () => {
  let pool: Pool, database: ScopeSigmaDatabase;
  beforeAll(() => { pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); database = drizzle({ client: pool, schema }); });
  afterAll(async () => pool.end());
  it("creates separate uniquely coded synthetic projects with exactly one start baseline, without touching another project", async () => {
    const service = new ProjectService(database);
    const browserKey = newUuidV7();
    const requestFor = (key: string, name: string) => new Request("http://localhost/api/tour/practice-projects", {
      headers: { "X-ScopeSigma-Actor-Key": key, "X-ScopeSigma-Actor-Name": encodeURIComponent(name) },
    });
    const actor = await requestActor(database, requestFor(browserKey, "Original browser author"));
    const sameKey = await requestActor(database, requestFor(browserKey, "Must not rewrite history"));
    expect(sameKey).toEqual(actor);
    expect((await database.select().from(schema.users).where(eq(schema.users.id, actor.userId)))[0]?.name).toBe("Original browser author");
    const renamed = await requestActor(database, requestFor(newUuidV7(), "New browser author"));
    expect(renamed.userId).not.toBe(actor.userId);
    const other = await service.createProject({ requestId: newUuidV7(), actor, code: `OTHER-${newUuidV7()}`, name: "Untouched project" });
    // Approved calculator definitions are shared across projects; publish them before the isolation snapshot.
    await createApprovedLegacyDefinitions(database, actor);
    const before = await new EditingQueries(database).snapshot(other.projectId);
    const auditBefore = await database.select().from(schema.auditEvents).where(eq(schema.auditEvents.projectId, other.projectId));
    const now = new Date("2026-10-14T18:23:45Z");
    const first = await createTourPracticeProject(database, actor, now), second = await createTourPracticeProject(database, renamed, now);
    expect(first.projectId).not.toBe(second.projectId); expect(first.code).toBe("TOUR-20261014-182345");
    expect(second.code).toMatch(/^TOUR-20261014-182345-[a-f0-9]{8}$/);
    for (const [result, expectedActor] of [[first, actor], [second, renamed]] as const) {
      const state = await new EditingQueries(database).snapshot(result.projectId);
      expect((await database.select().from(schema.projects).where(eq(schema.projects.id, result.projectId)))[0]?.hidden).toBe(true);
      expect(state.project.name).toBe("Guided tour practice · synthetic");
      expect(state.items.filter(item => item.values.nodeType === "WORK_PACKAGE")).toHaveLength(3);
      const revisions = await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.projectId, result.projectId));
      expect(revisions.length).toBeGreaterThan(0);
      expect(revisions.every(revision => revision.createdBy === expectedActor.userId && revision.actorAssurance === "LOCAL_UNVERIFIED")).toBe(true);
      const storedBaselines = await database.select().from(schema.baselines).where(eq(schema.baselines.projectId, result.projectId));
      expect(storedBaselines[0]?.createdBy).toBe(expectedActor.userId);
      const list = await new BaselineQueries(database).list(result.projectId);
      expect(list.baselines).toHaveLength(1); expect(list.baselines[0]).toMatchObject({ name: "Tour start", snapshotSequence: state.sequence });
    }
    expect(await new EditingQueries(database).snapshot(other.projectId)).toEqual(before);
    expect(await database.select().from(schema.auditEvents).where(eq(schema.auditEvents.projectId, other.projectId))).toEqual(auditBefore);
  }, 60000);
  it("retries normalized code conflicts when two practice projects start in the same second", async () => {
    const service = new ProjectService(database);
    const actor = { ...await service.ensureLocalUser({ externalKey: newUuidV7(), name: "Concurrent tour author" }), assurance: "LOCAL_UNVERIFIED" as const };
    await createApprovedLegacyDefinitions(database, actor);
    const now = new Date("2031-01-02T03:04:05Z"), prefix = "TOUR-20310102-030405";
    let arrived = 0, release!: () => void;
    const both = new Promise<void>(resolve => { release = resolve; });
    const original = ProjectService.prototype.createProject;
    const create = vi.spyOn(ProjectService.prototype, "createProject").mockImplementation(async function(this: ProjectService, input) {
      if (input.code === prefix) { arrived++; if (arrived === 2) release(); await both; }
      return original.call(this, input);
    });
    try {
      const results = await Promise.all([createTourPracticeProject(database, actor, now), createTourPracticeProject(database, actor, now)]);
      expect(arrived).toBe(2); expect(new Set(results.map(r => r.projectId)).size).toBe(2);
      expect(results.map(r => r.code)).toContain(prefix);
      expect(results.filter(r => r.code.startsWith(prefix + "-"))).toHaveLength(1);
      for (const result of results) expect((await new BaselineQueries(database).list(result.projectId)).baselines).toHaveLength(1);
    } finally { release(); create.mockRestore(); }
  }, 15000);

});
