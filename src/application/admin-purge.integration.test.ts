import { readSyntheticRoot } from "@/application/synthetic-root";
import { grantCreatorOwner, localAccess, ProjectAccessGrantService, type Access } from "./project-access";
import { SINGLE_CONNECTION_TEST_POOL_MAX } from "@/db/pool-limits";
import { addStoredImportProvenance } from "../../tests/fixtures/stored-import";
import { EditingQueries } from "@/application/editing-queries";
import { VocabularyService } from "@/application/vocabulary-service";
import { createHash } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BaselineService } from "@/application/baseline-service";
import { BillingPackageService } from "@/application/billing-package-service";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import { previewJiraEffort } from "@/application/jira-logged-effort-preview";
import { serverToday } from "@/application/weekly-hours-service";
import { lastWeekStart } from "@/domain/progress/weekly-hours";
import { setProjectHidden } from "@/application/project-visibility-service";
import { acquirePurgeConnection, callDatabasePurge, precheckPurge, purgeProject, readAdminDirectory } from "@/application/admin-purge-service";
import { projectPurgeTables } from "@/shared/project-purge-tables";
import * as schema from "@/db/schema";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { provisionApplicationRole, provisionPurgeRole, purgeRoleConnection } from "../../scripts/ops/application-role";
import { createBackup, readVerifiedBackup, verifyPurgeRecoveryRole } from "../../scripts/ops/database-recovery";
import { migrateDatabase } from "../../scripts/ops/database-support";
import { setProjectTemplate } from "./project-template-service";
import { ProjectCopyService } from "./project-copy-service";
import { copyTestCommit, copyTestPreview } from "./project-copy-test-fixture";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const signature = "public.admin_purge_project(uuid,uuid,text,bigint,jsonb,text,bigint,text,uuid,text)";
describe.sequential("ADR-049 database purge boundary", () => {
  const owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL }), app = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
  const purge = new Pool({ connectionString: purgeRoleConnection(process.env.TEST_DATABASE_URL!) });
  const database = drizzle({ client: app, schema }), service = new ProjectService(database), planning = new PlanningService(database);
  let actor: { userId: string; assurance: "LOCAL_UNVERIFIED" };
  beforeAll(async () => { actor = { ...await service.ensureLocalUser({ externalKey: `purge-${newUuidV7()}`, name: "Purge proof actor" }), assurance: "LOCAL_UNVERIFIED" }; });
  afterAll(async () => { await owner.end(); await app.end(); await purge.end(); });
  async function rich(withCopy = false) {
    const project = await service.createProject({ requestId: newUuidV7(), actor, code: `PURGE-${newUuidV7()}`, name: "Rich purge fixture" });
    const projectId = project.projectId;
    await seedSyntheticProject(database, { projectId, requestId: newUuidV7(), actor, dataset: createSyntheticDataset() });
    await addStoredImportProvenance(database, projectId, actor);
    const change = await service.createChangeSet({ projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Purge test enrichment", sourceType: "SYSTEM" });
    const command = () => ({ projectId, requestId: newUuidV7(), actor, changeSetId: change.entityId });
    const resource = await planning.createResourceType({ ...command(), key: "PLC", name: "PLC", sortOrder: 0 });
    const phase = (await owner.query("select id,current_revision_id from phases where project_id=$1 limit 1", [projectId])).rows[0];
    const item = (await owner.query("select s.id,s.current_revision_id from scope_items s join scope_item_revisions r on r.id=s.current_revision_id where s.project_id=$1 and r.node_type='WORK_PACKAGE' limit 1", [projectId])).rows[0];
    // D-222: a billing package (stable row, revision) assigned to the leaf belongs to the project too.
    const billing = await new BillingPackageService(database).create({ ...command(), code: "AP-001", name: "Rich package", modul: null });
    await service.reviseScopeItem({ ...command(), scopeItemId: item.id, baseRevisionId: item.current_revision_id, patch: { title: "Revised rich leaf", billingPackageId: billing.entityId, resourceAssignments: [{ resourceTypeId: resource.entityId, phaseId: phase.id, phaseRevisionId: phase.current_revision_id, assignmentUnits: "0.2", sortOrder: 0 }] } });
    const vocabulary = await new EditingQueries(database).snapshot(projectId);
    for (const [kind, entry] of [["TAG", vocabulary.tags[0]!], ["DIMENSION_VALUE", vocabulary.dimensions[0]!.values[0]!], ["RESOURCE_TYPE", vocabulary.resourceTypes[0]!], ["DEPARTMENT", vocabulary.departments.find(row => row.name === "Service")!]] as const) {
      await new VocabularyService(database).execute({ ...command(), action: "vocabulary.retire", kind, id: entry.id, baseRevisionId: null });
    }
    await service.setProductiveHours({ ...command(), baseRevisionId: null, productiveHoursPerDay: "7.5" });
    // D-219: the weekly hours setting and one confirmed import week (its snapshot) belong to the project too.
    await service.setWeeklyHoursSetting({ ...command(), baseRevisionId: null, enabled: true });
    const content = `Summary,Issue key,Time Spent,Labels\r\nLeaf,SYN-1,3600,wpid-${item.id}`;
    const jira = await previewJiraEffort(database, localAccess, projectId, content, "UTC");
    await service.commitJiraEffort({ ...command(), content, observedSequence: jira.observedSequence, fileDigest: jira.fileDigest,
      selectedIds: jira.totals.map(total => total.id), timeZone: "UTC", coveredWeek: lastWeekStart(serverToday("UTC", new Date())) });
    await new BaselineService(database).createBaseline({ projectId, actor, name: "Rich checkpoint" });
    if (withCopy) {
      const source = await service.createProject({ requestId: newUuidV7(), actor, code: `COPY-FOR-PURGE-${newUuidV7()}`, name: "Purge copy source" });
      const copied = await readSyntheticRoot(database, source.projectId);
      const existingRoot = await owner.query<{ scope_item_id: string }>(`select r.scope_item_id from scope_items s
        join scope_item_revisions r on r.project_id = s.project_id and r.id = s.current_revision_id
        where s.project_id = $1 and r.parent_scope_item_id is null and s.lifecycle_state = 'ACTIVE'`, [projectId]);
      const input = { sourceProjectId: source.projectId, sourceItemId: copied.scopeItemId,
        targetParentId: existingRoot.rows[0]!.scope_item_id, phaseChoices: {}, resourceChoices: {} };
      const preview = await copyTestPreview(database, projectId, input);
      await new ProjectCopyService(database).commit(projectId, copyTestCommit(input, preview), actor);
      await setProjectTemplate(database, localAccess, { projectId, requestId: newUuidV7(), actor, isTemplate: true, baseRevisionId: null });
    }
    await setProjectHidden(database, { projectId, requestId: newUuidV7(), actor, hidden: true, expectedHidden: false });
    return (await readAdminDirectory(app)).projects.find(project => project.id === projectId)!;
  }
  function args(project: Awaited<ReturnType<typeof rich>>): unknown[] {
    return [newUuidV7(), project.id, project.code, project.changeSequence, project.rowCounts,
      `scopesigma-2026-10-31T12-00-00-000Z-${newUuidV7()}.dump`, 100, "a".repeat(64), actor.userId, "SYNTHETIC"];
  }
  async function fingerprints(exclude: string) {
    const tables = (await owner.query("select tablename from pg_tables where schemaname='public' and tablename <> 'admin_project_purges' order by tablename")).rows;
    const result: Record<string, string> = {};
    for (const { tablename } of tables) {
      const filter = tablename === "projects" ? "where id <> $1" : projectPurgeTables.includes(tablename) ? "where project_id <> $1" : "";
      const rows = await owner.query(`select to_jsonb(t)::text as value from public."${tablename}" t ${filter} order by to_jsonb(t)::text collate "C"`, filter ? [exclude] : []);
      result[tablename] = createHash("sha256").update(JSON.stringify(rows.rows)).digest("hex");
    }
    return result;
  }
  it("rejects the old dump prefix at the database purge boundary", async () => {
    const target = await rich(), parameters = args(target);
    parameters[5] = String(parameters[5]).replace("scopesigma-", "scopedelta-");
    await expect(callDatabasePurge(purge, parameters)).rejects.toMatchObject({ code: "P1007", rollbackConfirmed: true, commitSent: false });
    expect((await owner.query("select 1 from projects where id=$1", [target.id])).rowCount).toBe(1);
  });
  it("covers every catalog project table with identical TS and SQL lists, hardened function and restricted grants", async () => {
    const catalog = (await owner.query("select table_name from information_schema.columns where table_schema='public' and column_name='project_id' and table_name <> 'admin_project_purges' order by table_name")).rows.map(row => row.table_name);
    expect([...projectPurgeTables]).toEqual(catalog);
    const definitionSql = await owner.query<{ sql: string }>("select pg_get_functiondef($1::regprocedure) as sql", [signature]);
    const sql = definitionSql.rows[0]!.sql;
    expect(sql.match(/table_names constant text\[\] := ARRAY\[([^\]]+)\]/)?.[1]?.split(",").map(name => name.replaceAll("'", ""))).toEqual(catalog);
    expect((await owner.query("select to_regclass('public.admin_settings') as settings")).rows[0].settings).toBeNull();
    expect((await owner.query("select count(*)::int as count from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='admin_purge_project'")).rows[0].count).toBe(1);
    await verifyPurgeRecoveryRole(purgeRoleConnection(process.env.TEST_DATABASE_URL!));
    await expect(callDatabasePurge(app, [newUuidV7(), newUuidV7(), "TEST", 1, {}, "synthetic.dump", 1, "a".repeat(64), newUuidV7(), "SYNTHETIC"])).rejects.toMatchObject({ code: "42501" });
    const definition = (await owner.query("select prosecdef,proisstrict,proconfig from pg_proc where oid=$1::regprocedure", [signature])).rows[0];
    expect(definition).toEqual({ prosecdef: true, proisstrict: true, proconfig: ["search_path=pg_catalog, pg_temp"] });
    expect((await owner.query("select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where p.oid in ($1::regprocedure,'public.project_purge_authorized(uuid)'::regprocedure) and a.grantee=0 and a.privilege_type='EXECUTE'", [signature])).rows).toEqual([]);
    expect((await app.query("select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and has_table_privilege(c.oid,'DELETE,TRUNCATE')")).rows).toEqual([]);
    for (const table of ["admin_project_purges"]) for (const query of [`insert into ${table} select * from ${table} where false`, `update ${table} set id=id where false`, `delete from ${table} where false`]) {
      await expect(app.query(query)).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("blocks both declared and actual two-database mismatches before backup or purge invocation", async () => {
    const target = await rich(), secondName = `scopesigma_purge_mismatch_${newUuidV7().replaceAll("-", "")}`;
    const secondUrl = new URL(process.env.TEST_DATABASE_URL!); secondUrl.pathname = `/${secondName}`;
    await owner.query(`create database "${secondName}"`);
    const second = new Pool({ connectionString: secondUrl.toString() });
    try {
      await migrateDatabase(secondUrl.toString());
      const capture = vi.fn<typeof createBackup>(), invoke = vi.fn(callDatabasePurge), purgePool = vi.fn(() => second);
      const dependencies = { precheck: precheckPurge, capture, verify: readVerifiedBackup, purge: invoke, purgePool, acquire: acquirePurgeConnection };
      const input = { confirmCode: target.code, expected: { changeSequence: target.changeSequence, rowCounts: target.rowCounts } };
      const appUrl = process.env.APP_TEST_DATABASE_URL!;
      const logBefore = (await owner.query("select count(*) from admin_project_purges")).rows;
      // A configured mismatch is refused before attempting the second connection.
      await expect(purgeProject(app, target.id, input, () => {}, async () => actor,
        { DATABASE_URL: appUrl, PURGE_DATABASE_URL: secondUrl.toString() }, dependencies)).rejects.toMatchObject({ code: "PURGE_CONNECTION_MISMATCH" });
      expect(purgePool).not.toHaveBeenCalled();
      // Even if the declared URLs match but the acquired connection is misdirected,
      // the real current_database() checks catch it before any backup or purge SQL.
      await expect(purgeProject(app, target.id, input, () => {}, async () => actor,
        { DATABASE_URL: appUrl, PURGE_DATABASE_URL: purgeRoleConnection(process.env.TEST_DATABASE_URL!) }, dependencies)).rejects.toMatchObject({ code: "PURGE_CONNECTION_MISMATCH" });
      expect(purgePool).toHaveBeenCalledOnce(); expect(capture).not.toHaveBeenCalled(); expect(invoke).not.toHaveBeenCalled();
      expect((await owner.query("select 1 from projects where id=$1", [target.id])).rowCount).toBe(1);
      expect((await owner.query("select count(*) from admin_project_purges")).rows).toEqual(logBefore);
      expect((await second.query("select count(*)::int as count from admin_project_purges")).rows[0].count).toBe(0);
    } finally { await second.end(); await owner.query(`drop database "${secondName}"`); }
  }, 60_000);
  it("handles a real held-connection failure during backup and retains the verified backup without deleting", async () => {
    // Keep the real full backup independent of the suite's 3000-estimate fixtures.
    const name = `scopesigma_purge_disconnect_${newUuidV7().replaceAll("-", "")}`;
    const adminUrl = new URL(process.env.TEST_DATABASE_URL!), appUrl = new URL(process.env.APP_TEST_DATABASE_URL!);
    adminUrl.pathname = appUrl.pathname = `/${name}`;
    const purgeUrl = purgeRoleConnection(adminUrl.href);
    await owner.query(`create database "${name}"`);
    const source = new Pool({ connectionString: adminUrl.href }), application = new Pool({ connectionString: appUrl.href });
    const dedicated = new Pool({ connectionString: purgeUrl, max: SINGLE_CONNECTION_TEST_POOL_MAX });
    let held: PoolClient | undefined;
    try {
      await migrateDatabase(adminUrl.href);
      await provisionApplicationRole(adminUrl.href, appUrl.href);
      await provisionPurgeRole(adminUrl.href, purgeUrl);
      const service = new ProjectService(drizzle({ client: application, schema }));
      const actor = await service.ensureLocalUser({ externalKey: name, name: "Disconnect proof actor" });
      await service.createProject({ requestId: newUuidV7(), actor: { ...actor, assurance: "LOCAL_UNVERIFIED" }, code: "DISCONNECT", name: "Small backup fixture", hidden: true });
      const target = (await readAdminDirectory(application)).projects[0]!, invoke = vi.fn(callDatabasePurge);
      const dependencies = {
        precheck: precheckPurge, verify: readVerifiedBackup, purge: invoke, purgePool: () => dedicated,
        acquire: async (application: Pool, dedicated: Pool) => { held = await acquirePurgeConnection(application, dedicated); return held; },
        capture: async (options: Parameters<typeof createBackup>[0]) => {
          const capture = await createBackup(options);
          const client = held!;
          const pid = (await client.query("select pg_backend_pid() as pid")).rows[0].pid;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const disconnected = new Promise<void>((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Purge client did not report its disconnect.")), 5000);
            client.once("error", () => resolve());
          });
          try { await Promise.all([disconnected, source.query("select pg_terminate_backend($1)", [pid])]); }
          finally { clearTimeout(timer); }
          return capture;
        },
      };
      const logBefore = (await source.query("select count(*) from admin_project_purges")).rows;
      await expect(purgeProject(application, target.id,
        { confirmCode: target.code, expected: { changeSequence: target.changeSequence, rowCounts: target.rowCounts } }, () => {}, async () => actor,
        { DATABASE_URL: appUrl.href, PURGE_DATABASE_URL: purgeUrl, BACKUP_DIRECTORY: process.env.BACKUP_DIRECTORY },
        dependencies)).rejects.toMatchObject({ code: "PURGE_CONNECTION_UNAVAILABLE", message: expect.stringContaining("Verified backup retained:"),
          details: { backup: { filename: expect.stringMatching(/\.dump$/), sha256: expect.stringMatching(/^[a-f0-9]{64}$/) } } });
      expect(invoke).not.toHaveBeenCalled();
      expect((await source.query("select 1 from projects where id=$1", [target.id])).rowCount).toBe(1);
      expect((await source.query("select count(*) from admin_project_purges")).rows).toEqual(logBefore);
    } finally {
      held?.release(new Error("Disconnect proof finished."));
      await dedicated.end(); await application.end(); await source.end();
      await owner.query(`drop database "${name}"`);
    }
  }, 60_000);
  it("reports contention for the real single-connection purge pool as BACKUP_BUSY", async () => {
    const single = new Pool({ connectionString: purgeRoleConnection(process.env.TEST_DATABASE_URL!), max: SINGLE_CONNECTION_TEST_POOL_MAX, connectionTimeoutMillis: 100 });
    try {
      const client = await acquirePurgeConnection(app, single);
      try { await expect(acquirePurgeConnection(app, single)).rejects.toMatchObject({ code: "BACKUP_BUSY", httpStatus: 409 }); }
      finally { client.release(); }
      const next = await acquirePurgeConnection(app, single); next.release();
    } finally { await single.end(); }
  });
  it("rejects every unsafe precondition atomically, including STRICT NULLs", async () => {
    const project = await rich(), original = await fingerprints("00000000-0000-0000-0000-000000000000");
    const logBefore = (await owner.query("select count(*) from admin_project_purges")).rows;
    for (const [index, value, code] of [
      [1, newUuidV7(), "P1003"], [2, "wrong-code", "P1005"], [3, project.changeSequence + 1, "P1006"],
      [4, { ...project.rowCounts, scope_items: project.rowCounts.scope_items + 1 }, "P1006"], [4, {}, "P1006"], [4, { ...project.rowCounts, extra: 0 }, "P1006"], [4, JSON.stringify([]), "P1006"],
      [5, "../invalid.dump", "P1007"], [6, 0, "P1007"], [7, "A".repeat(64), "P1007"],
    ] as const) {
      const parameters = args(project); parameters[index] = value;
      await expect(callDatabasePurge(purge, parameters)).rejects.toMatchObject({ code });
    }
    for (let index = 0; index < 10; index++) {
      const parameters = args(project); parameters[index] = null;
      expect((await purge.query("select public.admin_purge_project($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as result", parameters)).rows[0].result).toBeNull();
    }
    expect(await fingerprints("00000000-0000-0000-0000-000000000000")).toEqual(original);
    expect((await owner.query("select count(*) from admin_project_purges")).rows).toEqual(logBefore);
    await setProjectHidden(database, { projectId: project.id, requestId: newUuidV7(), actor, hidden: false, expectedHidden: true });
    const visible = (await readAdminDirectory(app)).projects.find(p => p.id === project.id)!;
    await expect(callDatabasePurge(purge, args(visible))).rejects.toMatchObject({ code: "P1004" });
    expect((await owner.query("select count(*) from admin_project_purges")).rows).toEqual(logBefore);
  }, 60_000);
  it("purges all rich rows including pointer cycles, keeps another rich project and globals byte-identical, and never weakens immutability", async () => {
    const fixture = await rich(true);
    await rich();
    const access = { mode: "entra", userId: actor.userId } as const satisfies Access;
    await database.transaction(tx => grantCreatorOwner(tx, access, fixture.id, { ...actor, assurance: "ENTRA_VERIFIED" }));
    const grants = new ProjectAccessGrantService(database);
    const pending = await grants.grant(access, { projectId: fixture.id, pendingEmail: "viewer@example.test", role: "EDITOR" });
    await grants.changeRole(access, { projectId: fixture.id, grantId: pending, role: "VIEWER" });
    const target = (await readAdminDirectory(app)).projects.find(project => project.id === fixture.id)!;
    expect(target.rowCounts.project_access_grants).toBe(3);
    await expect(precheckPurge(app, target.id, {
      confirmCode: target.code, expected: { changeSequence: target.changeSequence, rowCounts: target.rowCounts },
    })).resolves.toBeUndefined();
    expect(projectPurgeTables.filter(table => target.rowCounts[table] === 0)).toEqual([]);
    const before = await fingerprints(target.id);
    // Both owner and app continue to be subject to immutable-row rules outside a purge.
    for (const table of projectPurgeTables.filter(table => !["projects", "scope_items", "estimates", "phases"].includes(table))) {
      await expect(owner.query(`update public.${table} set ${table === "change_sets" ? "internal_reason=internal_reason || 'changed'" : "project_id=project_id"} where project_id=$1`, [target.id])).rejects.toMatchObject({ code: "55000" });
      await expect(owner.query(`delete from public.${table} where project_id=$1`, [target.id])).rejects.toMatchObject({ code: "55000" });
    }
    for (const table of ["projects", "scope_items", "estimates", "phases"]) await expect(owner.query(`delete from public.${table} where ${table === "projects" ? "id" : "project_id"}=$1`, [target.id])).rejects.toMatchObject({ code: "55000" });
    const parameters = args(target);
    expect(await callDatabasePurge(purge, parameters)).toEqual(target.rowCounts);
    expect(await fingerprints(target.id)).toEqual(before);
    for (const table of projectPurgeTables) expect((await owner.query(`select count(*)::int as count from public.${table} where project_id=$1`, [target.id])).rows[0].count).toBe(0);
    expect((await owner.query("select 1 from projects where id=$1", [target.id])).rows).toEqual([]);
    const log = (await owner.query("select * from admin_project_purges where id=$1", [parameters[0]])).rows[0];
    expect(log).toMatchObject({ project_id: target.id, project_code: target.code, row_counts: target.rowCounts, actor_name: "Purge proof actor" });
    for (const query of ["update admin_project_purges set project_name=project_name where id=$1", "delete from admin_project_purges where id=$1"]) await expect(owner.query(query, [parameters[0]])).rejects.toMatchObject({ code: "55000" });
    // A forged owner log from an earlier transaction cannot authorize a later delete.
    const survivor = (await readAdminDirectory(app)).projects.find(p => p.code.startsWith("PURGE-"))!;
    await owner.query("insert into admin_project_purges select $1,$2,project_code,project_name,project_created_at,final_change_sequence,row_counts,backup_filename,backup_bytes,backup_sha256,actor_user_id,actor_name,actor_assurance,source_revision,pg_current_xact_id(),transaction_timestamp() from admin_project_purges where id=$3", [newUuidV7(), survivor.id, parameters[0]]);
    await expect(owner.query("delete from scope_item_revisions where project_id=$1", [survivor.id])).rejects.toMatchObject({ code: "55000" });
  }, 60_000);
  it("locks the project before counting and serializes a concurrent visibility write", async () => {
    const project = await rich(), writer: PoolClient = await owner.connect();
    try {
      await writer.query("begin"); await writer.query("select 1 from projects where id=$1 for update", [project.id]);
      const purging = callDatabasePurge(purge, args(project));
      // Wait for a real lock waiter rather than guessing whether the purge has reached its lock.
      const deadline = Date.now() + 1500;
      let waiting = false;
      while (Date.now() < deadline) {
        waiting = !!(await owner.query("select 1 from pg_stat_activity where wait_event_type='Lock' and query like 'select public.admin_purge_project%'")).rowCount;
        if (waiting) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await writer.query("update projects set hidden=false,change_sequence=change_sequence+1 where id=$1", [project.id]);
      await writer.query("commit");
      await expect(purging).rejects.toMatchObject({ code: "P1004" });
      expect((await owner.query("select 1 from projects where id=$1", [project.id])).rowCount).toBe(1);
    } finally { await writer.query("rollback"); writer.release(); }
  }, 60_000);
});
