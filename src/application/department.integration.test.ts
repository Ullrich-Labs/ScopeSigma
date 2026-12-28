import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { EditingMutationResult, EditingScopeValues } from "@/contracts/editing";
import { STARTER_DEPARTMENTS } from "@/domain/department";
import { newUuidV7 } from "@/shared/uuid";
import { EditingQueries } from "./editing-queries";
import { EditingService } from "./editing-service";
import { ProjectExportService } from "./project-export-service";
import { ProjectImportService } from "./project-import-service";
import { ProjectService } from "./project-service";
import { ScopeWorkspaceQueries } from "./scope-workspace-queries";
import { readSyntheticRoot } from "./synthetic-root";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const app = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
const database = drizzle({ client: app, schema }), projects = new ProjectService(database), editing = new EditingService(database);
afterAll(async () => { await app.end(); });

async function fixture() {
  const actor = { ...await projects.ensureLocalUser({ externalKey: newUuidV7(), name: "Department author" }), assurance: "LOCAL_UNVERIFIED" as const };
  const { projectId, bootstrapChangeSetId: changeSetId } = await projects.createProject({ actor, requestId: newUuidV7(), code: newUuidV7(), name: "Department project" });
  const root = { entityId: (await readSyntheticRoot(database, projectId)).scopeItemId };
  const execute = (command: Record<string, unknown>) => editing.execute(projectId, { requestId: newUuidV7(), changeSetId, ...command }, actor) as Promise<EditingMutationResult>;
  const snapshot = () => new EditingQueries(database).snapshot(projectId);
  const values = (patch: Partial<EditingScopeValues>): EditingScopeValues => ({ nodeType: "WORK_PACKAGE", parentScopeItemId: root.entityId, title: "Package", outlineCode: null,
    description: null, actualEffortHours: null, completionPercent: null, contractType: "EFFORT_BASED", departmentId: null, statusCode: null, sortOrder: 0, tagIds: [], dimensionValueIds: [], resourceAssignments: [], ...patch });
  return { actor, projectId, changeSetId, root, execute, snapshot, values };
}

describe.sequential("D-208 Department/Expertise list", () => {
  it("starts every new project with the starter list and audits each entry", async () => {
    const f = await fixture();
    const departments = (await f.snapshot()).departments;
    expect(departments.map(row => [row.name, row.lifecycleState])).toEqual(STARTER_DEPARTMENTS.map(name => [name, "ACTIVE"]));
    const events = await database.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.projectId, f.projectId), eq(schema.auditEvents.eventType, "DEPARTMENT_CREATED")));
    expect(events.map(row => row.subjectId).sort()).toEqual(departments.map(row => row.id).sort());
  });

  it("requires an active department in the editor, rejects groups and retired entries, and keeps a saved retired entry", async () => {
    const f = await fixture();
    const software = (await f.snapshot()).departments.find(row => row.name === "Software")!;
    await expect(f.execute({ action: "scope.create", values: f.values({}) })).rejects.toMatchObject({ httpStatus: 422 });
    // A group never stores a department; a stale value from a type switch in the editor is dropped.
    const group = await f.execute({ action: "scope.create", values: f.values({ nodeType: "GROUP", contractType: null, title: "Group", sortOrder: 5, departmentId: software.id }) });
    expect((await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.scopeItemId, group.entityId)))[0]!.departmentId).toBeNull();
    const created = await f.execute({ action: "scope.create", values: f.values({ departmentId: software.id }) });
    const stored = (await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.scopeItemId, created.entityId)))[0]!;
    expect(stored).toMatchObject({ departmentId: software.id, discipline: null });

    const beforeRename = (await f.snapshot()).sequence;
    await f.execute({ action: "vocabulary.rename", kind: "DEPARTMENT", id: software.id, baseRevisionId: null, name: "Software engineering" });
    const workspace = new ScopeWorkspaceQueries(database);
    expect((await workspace.snapshot(f.projectId)).items.find(row => row.id === created.entityId)).toMatchObject({ departmentId: software.id, discipline: "Software engineering" });
    expect((await workspace.snapshot(f.projectId, beforeRename)).items.find(row => row.id === created.entityId)?.discipline).toBe("Software");

    const renamed = (await f.snapshot()).departments.find(row => row.id === software.id)!;
    await f.execute({ action: "vocabulary.retire", kind: "DEPARTMENT", id: software.id, baseRevisionId: renamed.currentRevisionId });
    await expect(f.execute({ action: "scope.create", values: f.values({ title: "Second", sortOrder: 1, departmentId: software.id }) })).rejects.toMatchObject({ httpStatus: 422 });
    const item = (await f.snapshot()).items.find(row => row.id === created.entityId)!;
    await f.execute({ action: "scope.revise", scopeItemId: item.id, baseRevisionId: item.revisionId, patch: { title: "Renamed package" } });
    expect((await f.snapshot()).items.find(row => row.id === item.id)!.values.departmentId).toBe(software.id);
  });

  it("adds departments in Project Setup and rejects names that differ only in case or spacing", async () => {
    const f = await fixture();
    const add = (name: string) => f.execute({ action: "projectSetup.add", values: { tags: [], dimensions: [], dimensionValues: [], resourceTypes: [], departments: [{ name }] } });
    await add("Commissioning");
    expect((await f.snapshot()).departments.map(row => row.name)).toContain("Commissioning");
    await expect(add("  commissioning ")).rejects.toMatchObject({ httpStatus: 422 });
  });

  it("carries the list, retired entries and work-package choices through project transfer", async () => {
    const f = await fixture();
    const testing = (await f.snapshot()).departments.find(row => row.name === "Testing")!;
    const service = (await f.snapshot()).departments.find(row => row.name === "Service")!;
    await f.execute({ action: "scope.create", values: f.values({ title: "Test package", departmentId: testing.id }) });
    await f.execute({ action: "vocabulary.retire", kind: "DEPARTMENT", id: service.id, baseRevisionId: null });
    const exported = (await new ProjectExportService(database).export(f.projectId)).document;
    expect(exported.formatVersion).toBe("1.8");
    expect(exported.departments).toEqual(STARTER_DEPARTMENTS.map(name => name === "Service" ? { name, retired: true } : { name }));
    const importer = new ProjectImportService(database), content = JSON.stringify({ ...exported, project: { ...exported.project, code: newUuidV7() } });
    const code = newUuidV7(), preview = await importer.preview({ content, code, name: "Imported departments" }); expect(preview.errors).toEqual([]);
    const result = await importer.commit({ content, code, name: "Imported departments", requestId: newUuidV7(), actor: f.actor, sha256: preview.sha256, fingerprint: preview.fingerprint,
      acknowledgedWarningIds: preview.warnings.map(row => row.id), changeSet: { reasonCode: "OTHER", internalReason: "Department round trip" } });
    const imported = await new EditingQueries(database).snapshot(result.projectId);
    expect(imported.departments.map(row => [row.name, row.lifecycleState])).toEqual(STARTER_DEPARTMENTS.map(name => [name, name === "Service" ? "RETIRED" : "ACTIVE"]));
    const item = imported.items.find(row => row.values.title === "Test package")!;
    expect(imported.departments.find(row => row.id === item.values.departmentId)?.name).toBe("Testing");
  });
});
