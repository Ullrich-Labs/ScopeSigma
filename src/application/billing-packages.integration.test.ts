import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { BillingPackageService, readBillingPackageView, readBillingPackages } from "@/application/billing-package-service";
import { BaselineService } from "@/application/baseline-service";
import { EditingQueries } from "@/application/editing-queries";
import { localAccess } from "@/application/project-access";
import { readProjectProgress } from "@/application/progress-service";
import { ProjectService } from "@/application/project-service";
import { decimal } from "@/domain/decimal";
import { seedJiraExportWorkspace } from "@/application/synthetic-jira-workspace";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

describe.sequential("billing packages (D-222 / ADR-118, #1043)", () => {
  let pool: Pool, ownerPool: Pool, database: ScopeSigmaDatabase;
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    ownerPool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  afterAll(async () => { await pool.end(); await ownerPool.end(); });

  async function setup() {
    const seed = await seedJiraExportWorkspace(database, `BILL-${newUuidV7().slice(-6)}`);
    const projects = new ProjectService(database, { access: localAccess });
    const billing = new BillingPackageService(database, { access: localAccess });
    const actor = { ...await projects.ensureLocalUser({ externalKey: `billing-${newUuidV7()}`, name: "Billing author" }), assurance: "LOCAL_UNVERIFIED" as const };
    const change = await projects.createChangeSet({ projectId: seed.projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Billing packages", sourceType: "MANUAL" });
    const command = () => ({ projectId: seed.projectId, actor, changeSetId: change.entityId, requestId: newUuidV7() });
    const id = (title: string) => [...seed.ids].find(([, name]) => name === title)![0];
    const sequence = async () => (await database.select({ value: schema.projects.changeSequence }).from(schema.projects).where(eq(schema.projects.id, seed.projectId)))[0]!.value;
    const current = async (scopeItemId: string) => (await new EditingQueries(database).snapshot(seed.projectId)).items.find(item => item.id === scopeItemId)!;
    const assign = async (scopeItemId: string, billingPackageId: string | null, extra: Record<string, unknown> = {}) => {
      const item = await current(scopeItemId);
      return projects.reviseScopeItem({ ...command(), scopeItemId, baseRevisionId: item.revisionId, patch: { billingPackageId, ...extra } });
    };
    return { seed, projects, billing, actor, change, command, id, sequence, current, assign };
  }

  it("keeps a revisioned list under the write protocol: unique IDs, 409 on a stale base, final retirement, no updates or deletes", async () => {
    const { seed, billing, command, sequence } = await setup();
    const before = await sequence();
    const request = command();
    const created = await billing.create({ ...request, code: " AP-001 ", name: "Mechanics", modul: "CDR2" });
    expect(await sequence()).toBe(before + 1);
    const [entry] = await readBillingPackages(database, seed.projectId);
    expect(entry).toMatchObject({ id: created.entityId, code: "AP-001", name: "Mechanics", modul: "CDR2", lifecycleState: "ACTIVE" });
    const revisions = () => database.select().from(schema.billingPackageRevisions).where(eq(schema.billingPackageRevisions.billingPackageId, created.entityId)).orderBy(schema.billingPackageRevisions.projectSequence);
    expect(await revisions()).toEqual([expect.objectContaining({ id: entry!.currentRevisionId, projectSequence: before + 1, changeSetId: request.changeSetId, code: "AP-001" })]);
    const events = await database.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.projectId, seed.projectId), eq(schema.auditEvents.subjectId, created.entityId)));
    expect(events.map(event => [event.eventType, event.subjectType, event.subjectRevisionId])).toEqual([["BILLING_PACKAGE_CREATED", "BILLING_PACKAGE", entry!.currentRevisionId]]);
    const [receipt] = await database.select().from(schema.projectMutationRequests).where(eq(schema.projectMutationRequests.requestId, request.requestId));
    expect(receipt).toMatchObject({ projectId: seed.projectId, committedSequence: before + 1 });

    // IDs are unique per project ignoring case, retired packages included; nothing is written.
    await expect(billing.create({ ...command(), code: "ap-001", name: "Again", modul: null })).rejects.toMatchObject({ httpStatus: 422 });
    const changed = await billing.revise({ ...command(), billingPackageId: created.entityId, baseRevisionId: entry!.currentRevisionId, code: "AP-001", name: "Mechanics and frame", modul: null });
    expect(changed.entityId).toBe(created.entityId);
    await expect(billing.revise({ ...command(), billingPackageId: created.entityId, baseRevisionId: entry!.currentRevisionId, code: "AP-001", name: "Stale", modul: null }))
      .rejects.toMatchObject({ httpStatus: 409 });
    const [renamed] = await readBillingPackages(database, seed.projectId);
    expect(renamed).toMatchObject({ name: "Mechanics and frame", modul: null });
    await billing.retire({ ...command(), billingPackageId: created.entityId, baseRevisionId: renamed!.currentRevisionId });
    const [retired] = await readBillingPackages(database, seed.projectId);
    expect(retired!.lifecycleState).toBe("RETIRED");
    await expect(billing.revise({ ...command(), billingPackageId: created.entityId, baseRevisionId: retired!.currentRevisionId, code: "AP-001", name: "Back", modul: null }))
      .rejects.toMatchObject({ httpStatus: 409 });
    await expect(billing.create({ ...command(), code: "AP-001", name: "Reuse", modul: null })).rejects.toMatchObject({ httpStatus: 422 });
    expect((await revisions()).map(row => row.lifecycleState)).toEqual(["ACTIVE", "ACTIVE", "RETIRED"]);

    // Revisions are immutable and packages are never deleted, even by the owner role.
    await expect(ownerPool.query("update billing_package_revisions set name = 'x' where billing_package_id = $1", [created.entityId])).rejects.toThrow();
    await expect(ownerPool.query("delete from billing_packages where id = $1", [created.entityId])).rejects.toThrow(/cannot be deleted/);
    await expect(ownerPool.query("update billing_packages set name = 'x' where id = $1", [created.entityId])).rejects.toThrow();
  });

  it("assigns groups and work packages, the nearest assignment wins, a retired package stays readable and other projects' packages are refused", async () => {
    const { seed, billing, command, id, current, assign, sequence } = await setup();
    const ap1 = (await billing.create({ ...command(), code: "AP-001", name: "Packaging", modul: "CDR2" })).entityId;
    const cr8 = (await billing.create({ ...command(), code: "CR08", name: "Glue change", modul: null })).entityId;
    await assign(seed.packaging, ap1);
    await assign(id("Glue unit"), cr8);
    await assign(id("Pallet wrapper"), ap1);

    const view = await readBillingPackageView(database, seed.projectId);
    const row = (code: string) => view.rows.find(entry => entry.code === code)!;
    // Packaging work: 12.25 h feeder + 10 h label printer + 0 h without estimate + 0 h zero effort; pallet wrapper 7.5 h direct.
    expect(row("AP-001")).toMatchObject({ plannedHours: "29.75", spentHours: "0", remainingHours: "29.75" });
    // The glue-unit group sits inside Packaging; its own assignment wins.
    expect(row("CR08")).toMatchObject({ plannedHours: "24", remainingHours: "24", workPackageCount: 1 });
    expect(view.unassignedWorkPackages.map(item => item.title)).toEqual(expect.arrayContaining(["Project management"]));
    expect(view.total.plannedHours).toBe([view.unassigned, ...view.rows].reduce((sum, entry) => sum + Number(entry.plannedHours), 0).toString());

    // Moving the glue work package out of its group changes what it inherits.
    const glueWorkPackage = [...seed.ids].find(([key, name]) => name === "Glue unit" && key !== id("Glue unit"))?.[0]
      ?? (await new EditingQueries(database).snapshot(seed.projectId)).items.find(item => item.values.title === "Glue unit" && item.values.nodeType === "WORK_PACKAGE")!.id;
    await assign(glueWorkPackage, null, { parentScopeItemId: seed.palletising, sortOrder: 9 });
    expect((await readBillingPackageView(database, seed.projectId)).rows.find(entry => entry.code === "CR08")!.workPackageCount).toBe(0);

    // A retired package keeps its assignments; an unrelated edit still saves, a new assignment is refused.
    const [, cr] = await readBillingPackages(database, seed.projectId);
    await billing.retire({ ...command(), billingPackageId: cr8, baseRevisionId: cr!.currentRevisionId });
    expect((await current(id("Glue unit"))).values.billingPackageId).toBe(cr8);
    await assign(id("Glue unit"), cr8, { title: "Glue unit group" });
    await expect(assign(seed.palletising, cr8)).rejects.toMatchObject({ httpStatus: 422 });

    // Project isolation: another project's package is refused without writing.
    const other = await setup();
    const foreign = (await other.billing.create({ ...other.command(), code: "AP-001", name: "Other project", modul: null })).entityId;
    const before = await sequence();
    await expect(assign(seed.spares, foreign)).rejects.toMatchObject({ httpStatus: 422 });
    await expect(billing.retire({ ...command(), billingPackageId: foreign, baseRevisionId: newUuidV7() })).rejects.toMatchObject({ httpStatus: 404 });
    expect(await sequence()).toBe(before);
  });
  it("reads the Billing packages view on Progress and forecasts hours spent + remaining effort", async () => {
    const projects = new ProjectService(database, { access: localAccess });
    const billing = new BillingPackageService(database, { access: localAccess });
    const actor = { ...await projects.ensureLocalUser({ externalKey: `billing-${newUuidV7()}`, name: "Billing author" }), assurance: "LOCAL_UNVERIFIED" as const };
    const { projectId } = await projects.createProject({ requestId: newUuidV7(), actor, code: `BILLP-${newUuidV7().slice(-6)}`, name: "Billing progress" });
    await seedSyntheticProject(database, { projectId, requestId: newUuidV7(), actor, dataset: createSyntheticDataset() });
    await new BaselineService(database).createBaseline({ projectId, actor, name: "Billing checkpoint" });
    const change = await projects.createChangeSet({ projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Billing packages", sourceType: "MANUAL" });
    const command = () => ({ projectId, actor, changeSetId: change.entityId, requestId: newUuidV7() });
    const ap1 = (await billing.create({ ...command(), code: "AP-001", name: "First group", modul: null })).entityId;
    const snapshot = await new EditingQueries(database).snapshot(projectId);
    const group = snapshot.items.find(item => item.values.nodeType === "GROUP" && item.values.parentScopeItemId !== null)!;
    await projects.reviseScopeItem({ ...command(), scopeItemId: group.id, baseRevisionId: group.revisionId, patch: { billingPackageId: ap1 } });
    // A work package overruns: far more hours spent than planned, so its remaining effort is 0, never below.
    const leaf = snapshot.items.find(item => item.values.nodeType === "WORK_PACKAGE")!;
    await projects.reviseScopeItem({ ...command(), scopeItemId: leaf.id, baseRevisionId: leaf.revisionId, patch: { actualEffortHours: "100000" } });

    const progress = await readProjectProgress(database, projectId, { today: "2026-12-09", timeZone: "UTC" });
    if (progress.status !== "READY") throw new Error("Expected a baseline.");
    const view = progress.billingPackages!;
    expect(view.rows.map(row => [row.code, row.workPackageCount > 0])).toEqual([["AP-001", true]]);
    expect([...view.rows, view.unassigned].reduce((sum, row) => sum + row.workPackageCount, 0)).toBe(view.total.workPackageCount);
    // Wherever the overrun package is listed, its remaining effort is 0; no figure goes below 0.
    expect(view.unassignedWorkPackages.filter(item => item.id === leaf.id).map(item => item.remainingHours).every(hours => hours === "0")).toBe(true);
    expect([...view.rows, view.unassigned, view.total, ...view.unassignedWorkPackages].every(row => !row.remainingHours.startsWith("-"))).toBe(true);
    // Forecast at finish = the Billing packages total of hours spent + remaining effort (same work packages).
    expect(progress.figures.totals.forecastAtFinishHours).toBe(decimal(view.total.spentHours).plus(view.total.remainingHours).toFixed());
    // The contract filter applies to both.
    const filtered = await readProjectProgress(database, projectId, { today: "2026-12-09", timeZone: "UTC", contractType: "NOT_SET" });
    if (filtered.status !== "READY") throw new Error("Expected a baseline.");
    const filteredTotal = filtered.billingPackages!.total;
    expect(filtered.figures.totals.forecastAtFinishHours).toBe(decimal(filteredTotal.spentHours).plus(filteredTotal.remainingHours).toFixed());
  });
});
