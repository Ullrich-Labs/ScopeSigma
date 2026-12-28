import { readFileSync } from "node:fs";
import { join } from "node:path";
import { count, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { JiraExportService } from "@/application/jira-export-service";
import { ProjectService } from "@/application/project-service";
import { jiraImporterTasks } from "@/domain/jira-export/jira-export";
import { seedJiraExportWorkspace } from "@/application/synthetic-jira-workspace";
import { ValidationError } from "@/application/errors";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const expected = (name: string) => readFileSync(join(__dirname, "../../tests/fixtures/jira-export", name), "utf8");
const exportedAt = new Date("2026-11-28T14:05:09.000Z");

/** Generated UUIDs differ per run; the expected package names them by title. */
function normalise(text: string, ids: Map<string, string>) {
  let result = text;
  for (const [id, title] of ids) result = result.replaceAll(id, `<${title.replace(/[^A-Za-z0-9]+/g, "_")}>`);
  return result;
}

describe.sequential("Jira export package from the current working state (#744)", () => {
  let pool: Pool, database: ScopeSigmaDatabase;
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  afterAll(async () => { await pool.end(); });

  it("exports the ticked groups as the committed expected package and writes nothing", async () => {
    const seed = await seedJiraExportWorkspace(database, `JIRA-${newUuidV7().slice(-6)}`);
    const state = async () => ({
      sequence: (await database.select({ value: schema.projects.changeSequence }).from(schema.projects).where(eq(schema.projects.id, seed.projectId)))[0]!.value,
      audit: (await database.select({ value: count() }).from(schema.auditEvents).where(eq(schema.auditEvents.projectId, seed.projectId)))[0]!.value,
      changeSets: (await database.select({ value: count() }).from(schema.changeSets).where(eq(schema.changeSets.projectId, seed.projectId)))[0]!.value,
    });
    const before = await state();
    const result = await new JiraExportService(database, () => exportedAt).export(seed.projectId, { groups: [seed.packaging, seed.palletising, seed.sealing] });
    expect(await state()).toEqual(before);

    expect(result.groups.map(group => [group.title, group.depth, group.workPackages])).toEqual([
      ["Packaging", 0, 5], ["Sealing", 1, 1], ["Glue unit", 2, 1], ["Palletising", 0, 1], ["Spare parts", 0, 1],
    ]);
    expect(result.ungroupedWorkPackages).toBe(1);
    expect(result.selection.refused).toBe(false);
    expect(result.selection.totals).toEqual({ epics: 4, tasks: 7, hours: "53.75" });
    expect(result.selection.notExported.map(item => item.title)).toEqual(["No estimate yet", "Zero effort"]);
    // Rovo only (#753): the response carries the instructions, with the data as their CSV block, and no separate data file.
    expect(result.files).toEqual({ instructions: expect.stringMatching(/^ScopeSigma-jira-JIRA-[A-Za-z0-9-]+-20261128T140509Z\.md$/),
      importerEpics: expect.stringMatching(/-20261128T140509Z-epics\.csv$/), importerTasks: expect.stringMatching(/-20261128T140509Z-tasks\.csv$/) });
    expect(result.selection).not.toHaveProperty("csv");
    expect(normalise(result.selection.instructions!, seed.ids)).toBe(expected("expected.md"));
  });

  it("refuses a title longer than Jira accepts with a list and rejects groups that are not tickable", async () => {
    const seed = await seedJiraExportWorkspace(database, `JIRA-${newUuidV7().slice(-6)}`);
    const service = new JiraExportService(database, () => exportedAt);
    const refused = await service.export(seed.projectId, { groups: [seed.spares] });
    expect(refused.selection.refused).toBe(true);
    expect(refused.selection.refusals.titleTooLong).toEqual([expect.objectContaining({ path: "Spare parts", length: 262 })]);
    expect(refused.selection.instructions).toBeNull();
    await expect(service.export(seed.projectId, { groups: [seed.root] })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.export(seed.projectId, { groups: [newUuidV7()] })).rejects.toBeInstanceOf(ValidationError);
  });

  it("follows the Epic ticks, lists work packages without an Epic group above them and rejects unknown Epic groups (#1040)", async () => {
    const seed = await seedJiraExportWorkspace(database, `JIRA-${newUuidV7().slice(-6)}`);
    const service = new JiraExportService(database, () => exportedAt);
    // Default and explicit outermost Epic ticks give the same package.
    const byDefault = await service.export(seed.projectId, { groups: [seed.packaging, seed.palletising] });
    const explicit = await service.export(seed.projectId, { groups: [seed.packaging, seed.palletising], epics: [seed.packaging, seed.palletising] });
    expect(explicit.selection).toEqual(byDefault.selection);
    // Only Sealing is an Epic group: the work packages directly under Packaging and in Palletising are listed, not dropped.
    const sealingOnly = await service.export(seed.projectId, { groups: [seed.packaging, seed.palletising], epics: [seed.sealing] });
    expect(sealingOnly.selection.totals).toEqual({ epics: 2, tasks: 2, hours: "24" });
    expect(sealingOnly.selection.notExported.map(item => [item.title, item.reason])).toEqual([
      ['Carton feeder, "type A" – Größe 2', "no-epic"], ["+Label printer =integration", "no-epic"], ["No estimate yet", "no-epic"], ["Zero effort", "no-epic"], ["Pallet wrapper", "no-epic"],
    ]);
    await expect(service.export(seed.projectId, { groups: [seed.packaging], epics: [newUuidV7()] })).rejects.toBeInstanceOf(ValidationError);
  });

  it("exports to existing epics and epics only with the right row counts and totals (#745)", async () => {
    const seed = await seedJiraExportWorkspace(database, `JIRA-${newUuidV7().slice(-6)}`);
    const service = new JiraExportService(database, () => exportedAt);
    const groups = [seed.packaging, seed.palletising];
    const missing = await service.export(seed.projectId, { groups, mode: "existing-epics", epicKeys: { [seed.packaging]: "DEMO-7" } });
    expect(missing.selection.refusals.epicKeys).toEqual([{ id: seed.palletising, title: "Palletising", key: "", problem: "missing" }]);
    expect(missing.selection.instructions).toBeNull();

    const existing = await service.export(seed.projectId, { groups, mode: "existing-epics", issueType: "Story", epicKeys: { [seed.packaging]: "DEMO-7", [seed.palletising]: "demo-8" } });
    expect(existing.selection).toMatchObject({ refused: false, mode: "existing-epics", issueType: "Story", totals: { epics: 0, tasks: 7, hours: "53.75" } });
    const data = existing.selection.instructions!.split("```csv\n")[1]!;
    expect(data.match(/^\d+,DEMO-7,Story,/gm)).toHaveLength(6);
    expect(data.match(/^\d+,DEMO-8,Story,Pallet wrapper,/gm)).toHaveLength(1);
    expect(data).not.toMatch(/,Epic,/);
    expect(existing.selection.instructions).toContain("There are 7 rows.");
    expect(existing.selection.instructions).toContain("The file holds 7 stories under 2 existing epics and no new epics.");
    expect(existing.selection.instructions).toContain("The file holds 53.75 hours in total.");

    const epics = await service.export(seed.projectId, { groups, mode: "epics-only" });
    expect(epics.selection.totals).toEqual({ epics: 4, tasks: 0, hours: "0" });
    expect(epics.selection.instructions).toContain("There are 4 rows.");
    expect(epics.selection.instructions).toContain("The file holds 4 epics and no tasks.");
  });

  it("prepares the importer files from one response, so a project edit before the tasks download cannot reach them (#757)", async () => {
    const seed = await seedJiraExportWorkspace(database, `JIRA-${newUuidV7().slice(-6)}`);
    const service = new JiraExportService(database, () => exportedAt);
    const groups = [seed.packaging, seed.palletising];
    const first = await service.export(seed.projectId, { groups });
    const { importer } = first.selection;
    expect(importer.epics.map(epic => epic.summary)).toEqual(["Design - Packaging", "Build - Packaging", "Site commissioning - Packaging", "Build - Palletising"]);
    expect(importer.epicsCsv!.split("\n").filter(line => line.startsWith("Epic,"))).toHaveLength(4);
    expect(importer.taskRows.map(row => [row.summary, row.estimateHours])).toContainEqual(["Pallet wrapper", "7.5"]);

    // After the epics file is loaded, a colleague retires the pallet wrapper.
    const projects = new ProjectService(database);
    const actor = { ...await projects.ensureLocalUser({ externalKey: `jira-${newUuidV7()}`, name: "Colleague" }), assurance: "LOCAL_UNVERIFIED" as const };
    const change = await projects.createChangeSet({ projectId: seed.projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Edit between downloads", sourceType: "SYSTEM" });
    const wrapper = [...seed.ids].find(([, title]) => title === "Pallet wrapper")![0];
    const [revision] = await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.scopeItemId, wrapper));
    const [estimate] = await database.select().from(schema.estimates).where(eq(schema.estimates.scopeItemId, wrapper));
    await projects.retireScopeSubtree({ projectId: seed.projectId, actor, changeSetId: change.entityId, requestId: newUuidV7(), rootScopeItemId: wrapper,
      baseRevisionIds: { [wrapper]: revision!.id }, baseEstimateRevisionIds: { [estimate!.id]: estimate!.currentRevisionId! }, retiredReason: "SCOPE_REMOVED" });
    const later = await service.export(seed.projectId, { groups });
    expect(later.selection.importer.taskRows.map(row => row.summary)).not.toContain("Pallet wrapper");

    // The dialog makes the tasks file from the first response it holds: unchanged, same run label.
    const keys = Object.fromEntries(importer.epics.map((epic, index) => [epic.ref, `PLAY-${134 + index}`]));
    const tasks = jiraImporterTasks(importer, keys).tasksCsv!;
    expect(tasks.split("\n")[0]).toBe("Parent,Work type,Summary,Description,Original Estimate,Labels,Labels,Labels,Labels,Labels,Labels");
    expect(tasks.match(/^PLAY-\d+,Task,/gm)).toHaveLength(7);
    expect(tasks).toMatch(/^PLAY-137,Task,Pallet wrapper,"[^"]*",1620000,/m); // 7.5 h x 216000
    expect(tasks).toContain(first.selection.runLabel);
  });
});
