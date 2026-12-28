import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { previewJiraEffort } from "@/application/jira-logged-effort-preview";
import { localAccess } from "@/application/project-access";
import { ProjectService } from "@/application/project-service";
import { seedJiraExportWorkspace } from "@/application/synthetic-jira-workspace";
import { readWeeklyHours, readWeeklyHoursSetting, serverToday } from "@/application/weekly-hours-service";
import { isoWeek, lastWeekStart } from "@/domain/progress/weekly-hours";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const addWeeks = (week: string, weeks: number) => new Date(Date.parse(`${week}T00:00:00Z`) + weeks * 7 * 86_400_000).toISOString().slice(0, 10);

describe.sequential("weekly hours import, snapshots and Hours by week (D-219 / ADR-116, #1021)", () => {
  let pool: Pool, ownerPool: Pool, database: ScopeSigmaDatabase;
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    ownerPool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  afterAll(async () => { await pool.end(); await ownerPool.end(); });

  async function setup() {
    const seed = await seedJiraExportWorkspace(database, `WEEK-${newUuidV7().slice(-6)}`);
    const projects = new ProjectService(database, { access: localAccess });
    const actor = { ...await projects.ensureLocalUser({ externalKey: `weekly-${newUuidV7()}`, name: "Weekly hours author" }), assurance: "LOCAL_UNVERIFIED" as const };
    const change = await projects.createChangeSet({ projectId: seed.projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Weekly import", sourceType: "MANUAL" });
    const id = (title: string) => [...seed.ids].find(([, name]) => name === title)![0];
    const csv = (rows: Array<[string, string, number]>) => ["Summary,Issue key,Time Spent,Labels",
      ...rows.map(([key, title, seconds]) => `Task,${key},${seconds},wpid-${id(title)}`)].join("\n");
    const commit = async (content: string, extra: { coveredWeek?: string; select?: "all" | "none" } = {}) => {
      const preview = await previewJiraEffort(database, localAccess, seed.projectId, content, "UTC");
      const selectedIds = extra.select === "none" ? [] : preview.totals.filter(total => total.change !== "same").map(total => total.id);
      return projects.commitJiraEffort({ content, observedSequence: preview.observedSequence, fileDigest: preview.fileDigest, changeSetId: change.entityId,
        selectedIds, projectId: seed.projectId, requestId: newUuidV7(), actor, timeZone: "UTC",
        ...(extra.coveredWeek ? { coveredWeek: extra.coveredWeek } : {}) });
    };
    const sequence = async () => (await database.select({ value: schema.projects.changeSequence }).from(schema.projects).where(eq(schema.projects.id, seed.projectId)))[0]!.value;
    const snapshots = () => database.select().from(schema.weeklyHoursSnapshots).where(eq(schema.weeklyHoursSnapshots.projectId, seed.projectId)).orderBy(schema.weeklyHoursSnapshots.projectSequence);
    return { seed, projects, actor, change, csv, commit, sequence, snapshots };
  }

  it("revisions the setting, writes the snapshot with the import's totals, and reads the weeks", async () => {
    const { seed, projects, actor, change, csv, commit, sequence, snapshots } = await setup();
    const today = serverToday("UTC");
    const last = lastWeekStart(today);
    expect(await readWeeklyHoursSetting(database, seed.projectId)).toEqual({ enabled: false, revisionId: null });

    // Setting off: no week is asked and no snapshot is written; a week sent anyway is refused.
    await commit(csv([["W-1", "Pallet wrapper", 3600]]));
    expect(await snapshots()).toEqual([]);
    await expect(commit(csv([["W-1", "Pallet wrapper", 7200]]), { coveredWeek: last })).rejects.toThrow(/Weekly hours import is off/);

    await projects.setWeeklyHoursSetting({ projectId: seed.projectId, actor, changeSetId: change.entityId, requestId: newUuidV7(), baseRevisionId: null, enabled: true });
    const setting = await readWeeklyHoursSetting(database, seed.projectId);
    expect(setting.enabled).toBe(true);
    const [settingEvent] = await database.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.projectId, seed.projectId),
      eq(schema.auditEvents.eventType, "PROJECT_WEEKLY_HOURS_SETTING_CHANGED")));
    expect(settingEvent).toMatchObject({ subjectRevisionId: setting.revisionId, summaryJson: { from: false, to: true } });
    await expect(projects.setWeeklyHoursSetting({ projectId: seed.projectId, actor, changeSetId: change.entityId, requestId: newUuidV7(), baseRevisionId: null, enabled: false }))
      .rejects.toThrow(/changed since you opened Project setup/);

    // Setting on: the week is required.
    await expect(commit(csv([["W-1", "Pallet wrapper", 7200]]))).rejects.toThrow(/choose the week it covers/);
    await expect(commit(csv([["W-1", "Pallet wrapper", 7200]]), { coveredWeek: addWeeks(last, 1) })).rejects.toThrow(/has not ended yet/);

    // First import (two weeks ago) is the opening balance: 1 h typed before plus the import.
    const twoWeeksAgo = addWeeks(last, -1);
    await commit(csv([["W-1", "Pallet wrapper", 7200], ["W-2", 'Carton feeder, "type A" – Größe 2', 1800]]), { coveredWeek: twoWeeksAgo });
    const afterFirst = await sequence();
    expect(await snapshots()).toMatchObject([{ weekStart: twoWeeksAgo, projectSequence: afterFirst, changeSetId: change.entityId, createdBy: actor.userId }]);
    const [confirmed] = await database.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.projectId, seed.projectId),
      eq(schema.auditEvents.eventType, "WEEKLY_HOURS_IMPORT_CONFIRMED")));
    expect(confirmed).toMatchObject({ projectSequence: afterFirst, subjectType: "PROJECT", summaryJson: { week: isoWeek(twoWeeksAgo).isoLabel, changedTotals: 2 } });

    // Last week not imported yet: blocked for ranges including it, earlier weeks available.
    const blocked = await readWeeklyHours(database, seed.projectId, { today, level: 2 });
    expect(blocked).toMatchObject({ missingLastWeek: true, blocked: true, rows: [] });
    const earlier = await readWeeklyHours(database, seed.projectId, { today, level: 2, toWeek: twoWeeksAgo });
    expect(earlier.blocked).toBe(false);
    expect(earlier.rows[0]).toMatchObject({ kind: "TOTAL", periodHours: "2.5" });

    // An earlier week than the latest import is refused.
    await expect(commit(csv([["W-1", "Pallet wrapper", 9000]]), { coveredWeek: addWeeks(last, -2) })).rejects.toThrow(/earlier than the latest imported week/);

    // Last week: a lower total is a correction; then a re-import of the same week without changes replaces it.
    await commit(csv([["W-1", "Pallet wrapper", 5400], ["W-2", 'Carton feeder, "type A" – Größe 2', 9000]]), { coveredWeek: last });
    await commit(csv([["W-1", "Pallet wrapper", 5400], ["W-2", 'Carton feeder, "type A" – Größe 2', 9000]]), { coveredWeek: last, select: "none" });
    expect((await snapshots()).map(row => row.weekStart)).toEqual([twoWeeksAgo, last, last]);

    const view = await readWeeklyHours(database, seed.projectId, { today, level: 2, fromWeek: twoWeeksAgo });
    expect(view).toMatchObject({ missingLastWeek: false, blocked: false, fromWeek: twoWeeksAgo, toWeek: last });
    expect(view.columns.map(column => column.status)).toEqual(["OPENING", "IMPORTED"]);
    const mechanical = view.rows.find(row => row.label === "Mechanical")!;
    expect(mechanical.cells).toEqual([{ hours: "2.5", correction: false }, { hours: "1.5", correction: true }]);
    expect(view.rows.filter(row => row.kind === "ITEM").map(row => [row.label, row.periodHours])).toEqual([["Packaging", "2.5"], ["Palletising", "1.5"]]);
    // Opening balance plus every week equals the recorded total at the latest import (2.5 h + 1.5 h).
    expect(view.rows[0]!.periodHours).toBe("4");
    expect(view.sinceLatestImport).toBe("0");
  });

  it("never updates or deletes a snapshot", async () => {
    const { seed, projects, actor, change, csv, commit, snapshots } = await setup();
    await projects.setWeeklyHoursSetting({ projectId: seed.projectId, actor, changeSetId: change.entityId, requestId: newUuidV7(), baseRevisionId: null, enabled: true });
    await commit(csv([["W-1", "Pallet wrapper", 3600]]), { coveredWeek: lastWeekStart(serverToday("UTC")) });
    const [snapshot] = await snapshots();
    await expect(ownerPool.query("update weekly_hours_snapshots set week_start = week_start - 7 where id = $1", [snapshot!.id])).rejects.toThrow(/immutable/);
    await expect(ownerPool.query("delete from weekly_hours_snapshots where id = $1", [snapshot!.id])).rejects.toThrow(/immutable/);
    await expect(ownerPool.query("delete from project_weekly_hours_setting_revisions where project_id = $1", [seed.projectId])).rejects.toThrow(/immutable/);
  });

  it("rejects a snapshot that is not on a Monday, outside the write protocol or in another project's Change Set", async () => {
    const { seed, change, actor, sequence } = await setup();
    const other = await setup();
    const insert = (weekStart: string, projectSequence: number, changeSetId: string) => ownerPool.query(
      "insert into weekly_hours_snapshots (id, project_id, project_sequence, week_start, change_set_id, created_by, actor_assurance) values ($1,$2,$3,$4,$5,$6,'LOCAL_UNVERIFIED')",
      [newUuidV7(), seed.projectId, projectSequence, weekStart, changeSetId, actor.userId]);
    const next = (await sequence()) + 1;
    await expect(insert("2026-12-01", next, change.entityId)).rejects.toThrow(/weekly_hours_snapshots_week_monday/);
    await expect(insert("2026-11-30", next, other.change.entityId)).rejects.toThrow(/weekly_hours_snapshots_change_set_fk/);
    await expect(insert("2026-11-30", 1, change.entityId)).rejects.toThrow();
  });
  it("closes a week with the hours entered by hand: same immutable snapshot, own Change Set, week limits (D-223, #1042)", async () => {
    const { seed, projects, actor, change, csv, commit, sequence, snapshots } = await setup();
    const today = serverToday("UTC");
    const last = lastWeekStart(today);
    const close = (weekStart: string, expectedLatestImportedWeek: string | null) => projects.closeWeeklyHoursWeek({ projectId: seed.projectId, actor,
      requestId: newUuidV7(), weekStart, expectedLatestImportedWeek, timeZone: "UTC" });
    // Setting off: not offered, refused.
    await expect(close(last, null)).rejects.toThrow(/Weekly hours import is off/);
    await projects.setWeeklyHoursSetting({ projectId: seed.projectId, actor, changeSetId: change.entityId, requestId: newUuidV7(), baseRevisionId: null, enabled: true });
    const twoWeeksAgo = addWeeks(last, -1);
    await commit(csv([["W-1", "Pallet wrapper", 7200]]), { coveredWeek: twoWeeksAgo });
    expect(await readWeeklyHours(database, seed.projectId, { today, level: 2 })).toMatchObject({ missingLastWeek: true, blocked: true });

    // Hours typed by hand after the import, then the week is closed without a file.
    const wrapper = [...seed.ids].find(([, name]) => name === "Pallet wrapper")![0];
    const [item] = await database.select({ revisionId: schema.scopeItems.currentRevisionId }).from(schema.scopeItems).where(eq(schema.scopeItems.id, wrapper));
    await projects.reviseScopeItem({ projectId: seed.projectId, actor, changeSetId: change.entityId, requestId: newUuidV7(), scopeItemId: wrapper,
      baseRevisionId: item!.revisionId!, patch: { actualEffortHours: "3.25" } });
    await expect(close(addWeeks(last, 1), twoWeeksAgo)).rejects.toThrow(/has not ended yet/);
    await expect(close(addWeeks(last, -2), twoWeeksAgo)).rejects.toThrow(/earlier than the latest imported week/);
    const before = await sequence();
    await close(last, twoWeeksAgo);
    expect(await sequence()).toBe(before + 1);
    const closed = (await snapshots()).at(-1)!;
    expect(closed).toMatchObject({ weekStart: last, projectSequence: before + 1, createdBy: actor.userId, actorAssurance: "LOCAL_UNVERIFIED" });
    // Fix round 0, item 2: the closure is its own Change Set (closed, same project, this sequence), not the one used for the hours.
    expect(closed.changeSetId).not.toBe(change.entityId);
    const [own] = await database.select().from(schema.changeSets).where(eq(schema.changeSets.id, closed.changeSetId));
    expect(own).toMatchObject({ projectId: seed.projectId, createdSequence: before + 1, sourceType: "SYSTEM", internalReason: `Week ${Number(isoWeek(last).label.slice(1))} closed by hand` });
    expect(own!.closedAt).not.toBeNull();
    const [event] = await database.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.projectId, seed.projectId),
      eq(schema.auditEvents.eventType, "WEEKLY_HOURS_WEEK_CLOSED")));
    expect(event).toMatchObject({ projectSequence: before + 1, changeSetId: closed.changeSetId, subjectType: "PROJECT",
      summaryJson: { week: isoWeek(last).isoLabel, weekStart: last, snapshotId: closed.id, source: "MANUAL" } });

    // The block is lifted and the week's hours are the totals now minus those at the previous snapshot (3.25 h − 2 h).
    const view = await readWeeklyHours(database, seed.projectId, { today, level: 2, fromWeek: twoWeeksAgo });
    expect(view).toMatchObject({ missingLastWeek: false, blocked: false });
    expect(view.rows[0]!.cells).toEqual([{ hours: "2", correction: false }, { hours: "1.25", correction: false }]);
    expect(view.exportRows.length).toBeGreaterThan(0);

    // Closing the same week again replaces it (the latest snapshot counts); the snapshot is immutable.
    await close(last, last);
    expect((await snapshots()).map(row => row.weekStart)).toEqual([twoWeeksAgo, last, last]);
    await expect(ownerPool.query("update weekly_hours_snapshots set week_start = week_start - 7 where id = $1", [closed.id])).rejects.toThrow(/immutable/);
    await expect(ownerPool.query("delete from weekly_hours_snapshots where id = $1", [closed.id])).rejects.toThrow(/immutable/);
  });

  it("refuses a second close from the same starting state with 409 and writes one snapshot (fix round 0, item 1)", async () => {
    const { seed, projects, actor, change, csv, commit, snapshots } = await setup();
    await projects.setWeeklyHoursSetting({ projectId: seed.projectId, actor, changeSetId: change.entityId, requestId: newUuidV7(), baseRevisionId: null, enabled: true });
    const last = lastWeekStart(serverToday("UTC"));
    const previous = addWeeks(last, -1);
    await commit(csv([["W-1", "Pallet wrapper", 3600]]), { coveredWeek: previous });
    // Two editors opened the dialog while week N−1 was the latest recorded week; both close week N.
    const close = () => projects.closeWeeklyHoursWeek({ projectId: seed.projectId, actor, requestId: newUuidV7(), weekStart: last,
      expectedLatestImportedWeek: previous, timeZone: "UTC" });
    await close();
    await expect(close()).rejects.toMatchObject({ code: "STALE_REVISION", message: "Another week was recorded meanwhile. Open the dialog again to see the current weeks." });
    expect((await snapshots()).filter(row => row.weekStart === last)).toHaveLength(1);
  });

  it("refuses to confirm a week with a file that has no hours for this project's work packages (review fix 2)", async () => {
    const { seed, projects, actor, change, commit, sequence, snapshots } = await setup();
    await projects.setWeeklyHoursSetting({ projectId: seed.projectId, actor, changeSetId: change.entityId, requestId: newUuidV7(), baseRevisionId: null, enabled: true });
    const today = serverToday("UTC");
    const before = await sequence();
    // Only a label of another project's work package: a problem row, no matched total.
    const foreign = ["Summary,Issue key,Time Spent,Labels", `Task,X-1,3600,wpid-${newUuidV7()}`].join("\n");
    await expect(commit(foreign, { coveredWeek: lastWeekStart(today), select: "none" })).rejects.toThrow("This file has no hours for this project's work packages.");
    expect(await snapshots()).toEqual([]);
    expect(await sequence()).toBe(before);
    expect(await readWeeklyHours(database, seed.projectId, { today, level: 2 })).toMatchObject({ missingLastWeek: true, blocked: true });
  });
});
