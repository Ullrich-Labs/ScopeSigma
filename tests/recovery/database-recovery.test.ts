import { assertRecoveryEnvironment } from "@/verification/recovery-environment";
import { proveRestoreWindow } from "./restore-window";
import { createHash } from "node:crypto";
import { RecoveryDiagnosticsClient } from "../../scripts/ops/recovery-diagnostics-client";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { expect, it, vi } from "vitest";
import { changeCompanyLogo, readCompanyLogo } from "@/application/company-logo-service";
import { validateCompanyLogo } from "@/application/company-logo-image";
import { localAccess } from "@/application/project-access";
import { PNG } from "pngjs";
import { ConfiguredCalculatorService } from "@/application/configured-calculator-service";
import { plcCustomerRequest } from "@/domain/calculators/plc-customer-request";
import { BaselineService } from "@/application/baseline-service";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { addStoredImportProvenance } from "../fixtures/stored-import";
import { ProjectService } from "@/application/project-service";
import * as schema from "@/db/schema";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";
import { createBackup, databaseConnection, restoreBackup } from "../../scripts/ops/database-recovery";
import { migrateDatabase } from "../../scripts/ops/database-support";
import { provisionApplicationRole } from "../../scripts/ops/application-role";
import { assertStoredRecoveryFacts, captureRecoveryManifest, fingerprint } from "../../scripts/ops/recovery-manifest";
import { renderBaselineReport } from "@/domain/delta/baseline-report";

vi.mock("@/domain/delta/baseline-report", async importOriginal => {
  const original = await importOriginal<typeof import("@/domain/delta/baseline-report")>();
  return { ...original, renderBaselineReport: vi.fn(original.renderBaselineReport) };
});

it("captures with the restricted app role and restores consistent baselines on a separate instance without overwrites", async () => {
  const { sourceAdmin: sourceConnection, targetAdmin: targetConnection, application } = assertRecoveryEnvironment(process.env);
  const sourceAdminUrl = sourceConnection.href, targetAdminUrl = targetConnection.href;
  const applicationUrl = application.href;
  const sourceAdmin = new Client({ connectionString: sourceAdminUrl }), targetAdmin = new Client({ connectionString: targetAdminUrl });
  await sourceAdmin.connect(); await targetAdmin.connect();
  const id = newUuidV7().replaceAll("-", ""), sourceName = `scopesigma_recovery_proof_${id}`, targetName = `scopesigma_restore_${id}`;
  const sourceUrl = databaseConnection(sourceAdminUrl, sourceName);
  const directory = path.resolve(process.env.BACKUP_DIRECTORY ?? ".tmp/recovery-proof", id);
  let pool: Pool | undefined; let appPool: Pool | undefined;
  try {
    const sourceSystem = (await sourceAdmin.query("select system_identifier::text from pg_control_system()" )).rows[0].system_identifier;
    const targetSystem = (await targetAdmin.query("select system_identifier::text from pg_control_system()" )).rows[0].system_identifier;
    expect(sourceSystem).not.toBe(targetSystem);
    await sourceAdmin.query(`create database "${sourceName}" template template0`);
    await migrateDatabase(sourceUrl);
    const sourceApplication = new URL(sourceUrl), requestedApplication = new URL(applicationUrl);
    sourceApplication.username = requestedApplication.username;
    sourceApplication.password = requestedApplication.password;
    await provisionApplicationRole(sourceUrl, sourceApplication.toString(), { preserveExistingRole: true });
    pool = new Pool({ connectionString: sourceUrl });
    const database = drizzle({ client: pool, schema }), projectService = new ProjectService(database);
    const actor = { ...(await projectService.ensureLocalUser({ externalKey: `recovery-${id}`, name: "Synthetic recovery operator" })), assurance: "LOCAL_UNVERIFIED" as const };
    const project = await projectService.createProject({ actor, requestId: newUuidV7(), code: "RECOVERY-PROOF", hidden: true, name: "Synthetic recovery import" });
    await pool.query(`insert into admin_project_purges values($1,$2,'RECOVERED-PURGE','Synthetic earlier purge',now(),1,'{}','synthetic.dump',100,$3,$4,'Synthetic recovery operator','LOCAL_UNVERIFIED','SYNTHETIC',pg_current_xact_id(),transaction_timestamp())`, [newUuidV7(), newUuidV7(), "a".repeat(64), actor.userId]);
    await seedSyntheticProject(database, { projectId: project.projectId, requestId: newUuidV7(), actor, dataset: createSyntheticDataset() });
    await pool.query(`insert into diagnostic_events (id,time,level,source,action,message,server_instance) values ($1,now(),'info','server','http.request','API request completed.',$1)`, [newUuidV7()]);
    // Pre-retirement import provenance (D-167) must survive backup and restore.
    const imported = await addStoredImportProvenance(database, project.projectId, actor);
    const calculators = new ConfiguredCalculatorService(database);
    const configured = await calculators.execute({ action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }, actor);
    await calculators.execute({ action: "publish", requestId: newUuidV7(), id: configured.id, expectedRevision: 1 }, actor);
    const pending = await calculators.execute({ action: "create", requestId: newUuidV7(), familyId: configured.familyId, version: "2", definition: plcCustomerRequest }, actor);
    const baselineA = await new BaselineService(database).createBaseline({ projectId: project.projectId, actor, name: "Recovery A" });
    const item = (await pool.query("select item.id,item.current_revision_id from scope_items item join scope_item_revisions revision on revision.id=item.current_revision_id and revision.project_id=item.project_id where item.project_id=$1 and revision.node_type='WORK_PACKAGE' order by item.id limit 1", [project.projectId])).rows[0];
    await projectService.reviseScopeItem({ projectId: project.projectId, requestId: newUuidV7(), changeSetId: project.bootstrapChangeSetId,
      actor, scopeItemId: item.id, baseRevisionId: item.current_revision_id, patch: { title: "Changed before recovery baseline B" } });
    const baselineB = await new BaselineService(database).createBaseline({ projectId: project.projectId, actor, name: "Recovery B" });
    const png = new PNG({ width: 8, height: 2 });
    png.data.fill(255);
    const logo = validateCompanyLogo(PNG.sync.write(png));
    const writePool = new Pool({ connectionString: sourceApplication.toString() });
    try {
      const app = drizzle({ client: writePool, schema });
      await changeCompanyLogo(app, actor, localAccess, logo);
      await changeCompanyLogo(app, actor, localAccess, null);
      await changeCompanyLogo(app, actor, localAccess, logo);
    } finally { await writePool.end(); }
    const backup = await createBackup({ connectionString: sourceApplication.toString(), directory, sourceRevision: "SYNTHETIC-OLDER-RENDERER", sourceDirty: "true",
      onProgress: async () => { await projectService.createProject({ actor, requestId: newUuidV7(), code: "AFTER-SNAPSHOT", name: "Concurrent project excluded from backup" }); } });
    // Model an artifact from an older renderer without mocking the capture's
    // separate worker. Only code-dependent report diagnostics differ; every
    // stored fact and the dump checksum still come from the real capture.
    for (const report of backup.metadata.manifest.reports) {
      const historical = createHash("sha256").update(`Older renderer text: ${report.metric}`).digest("hex");
      expect(report.reportSha256).not.toBe(historical);
      report.reportSha256 = historical;
    }
    backup.metadata.manifestSha256 = fingerprint(backup.metadata.manifest);
    await writeFile(backup.metadataPath, JSON.stringify(backup.metadata, null, 2) + "\n");
    expect(backup.metadata.manifest.excludedTableData).toEqual(["public.diagnostic_events"]);
    expect(backup.metadata.manifest.tables.find(table => table.name === "diagnostic_events")).toBeUndefined();
    const renderer = vi.mocked(renderBaselineReport);
    renderer.mockImplementation(() => { throw new Error("Current renderer must not run during restore"); });
    renderer.mockClear();
    const diagnostics = vi.spyOn(RecoveryDiagnosticsClient.prototype, "capture").mockImplementation(async () => {
      throw new Error("Current diagnostics worker must not run during restore");
    });
    expect(backup.metadata.manifest.tables.find(table => table.name === "projects")?.rowCount).toBe(1);
    expect(backup.metadata.manifest.tables.find(table => table.name === "company_logo_revisions")?.rowCount).toBe(3);
    expect(backup.metadata.manifest.baselines.map(row => row.baselineId)).toEqual([baselineA.baselineId, baselineB.baselineId]);
    expect(backup.metadata.manifest.reports).toHaveLength(5);
    expect(backup.metadata.manifest.tables.find(table => table.name === "calculator_definition_events")?.rowCount).toBe(3);
    expect(backup.metadata.manifest.tables.find(table => table.name === "admin_settings")).toBeUndefined();
    expect(backup.metadata.manifest.tables.find(table => table.name === "admin_project_purges")?.rowCount).toBe(1);
    for (const table of ["legacy_imports", "legacy_source_mappings", "legacy_import_rows"]) expect(backup.metadata.manifest.tables.find(row => row.name === table)?.rowCount).toBe(1);
    expect(Number((await pool.query("select count(*) from projects")).rows[0].count)).toBe(2);
    const result = await proveRestoreWindow(() => restoreBackup({ dumpPath: backup.dumpPath, adminConnectionString: targetAdminUrl, applicationConnectionString: applicationUrl, targetDatabase: targetName }));
    const logCheck = new Client({ connectionString: databaseConnection(targetAdminUrl, targetName) });
    await logCheck.connect();
    try { expect((await logCheck.query("select count(*)::int as n from diagnostic_events")).rows[0].n).toBe(0); }
    finally { await logCheck.end(); }
    expect(renderer).not.toHaveBeenCalled();
    expect(diagnostics).not.toHaveBeenCalled();
    expect(result.receipt).toMatchObject({ status: "PASS", source: { databaseName: sourceName }, target: { databaseName: targetName },
      verification: { baselineCount: 2, reportCount: 5, basis: "STORED_DATA_V1" }, applicationRole: { verified: true } });
    const restoredAdmin = new Client({ connectionString: databaseConnection(targetAdminUrl, targetName) });
    await restoredAdmin.connect();
    try {
      // Real stored report-source row tampering, bypassing immutability as an
      // administrator might. Roll it back after proving verification refuses it.
      await restoredAdmin.query("begin");
      await restoredAdmin.query("set local session_replication_role=replica");
      await restoredAdmin.query("update scope_item_revisions set title='Tampered report source' where id=(select id from scope_item_revisions order by id limit 1)");
      const tampered = await captureRecoveryManifest(restoredAdmin, { includeDerivedDiagnostics: false });
      expect(() => assertStoredRecoveryFacts(backup.metadata.manifest, tampered)).toThrow("stored rows");
      await restoredAdmin.query("rollback");
    } finally { await restoredAdmin.end(); }
    appPool = new Pool({ connectionString: databaseConnection(applicationUrl, targetName) });
    expect(Number((await appPool.query("select count(*) from projects")).rows[0].count)).toBe(1);
    expect(Number((await appPool.query("select count(*) from baseline_membership_seals")).rows[0].count)).toBe(2);
    const restoredLogo = await readCompanyLogo(drizzle({ client: appPool, schema }));
    expect(restoredLogo).toMatchObject({ ...logo, uploadedBy: "Synthetic recovery operator" });
    await expect(appPool.query("update company_logo_revisions set actor_name='Changed'")).rejects.toMatchObject({ code: "42501" });
    const restoredCalculators = new ConfiguredCalculatorService(drizzle({ client: appPool, schema }));
    expect(await restoredCalculators.read(configured.id)).toMatchObject({ status: "PUBLISHED", definition: plcCustomerRequest, publishedBy: actor.userId });
    expect(await restoredCalculators.read(pending.id)).toMatchObject({ status: "DRAFT", draftRevision: 1, definition: plcCustomerRequest });
    await expect(appPool.query("update calculator_definition_events set action='save'")).rejects.toMatchObject({ code: "42501" });
    // Zero-row statements still require privileges; they cannot alter recovered history.
    await expect(appPool.query("delete from estimate_revisions where false")).rejects.toMatchObject({ code: "42501" });
    await expect(appPool.query("update estimate_revisions set inputs_json=inputs_json where false")).rejects.toMatchObject({ code: "42501" });
    await expect(appPool.query("update drizzle.__drizzle_migrations set hash=hash where false")).rejects.toMatchObject({ code: "42501" });
    await expect(appPool.query("select nextval('drizzle.__drizzle_migrations_id_seq')")).rejects.toMatchObject({ code: "42501" });
    expect((await appPool.query("select hidden from projects")).rows[0].hidden).toBe(true);
    expect((await appPool.query("select count(*)::int as count from admin_project_purges")).rows[0].count).toBe(1);
    for (const table of ["legacy_imports", "legacy_source_mappings", "legacy_import_rows"]) expect((await appPool.query(`select count(*)::int as count from ${table}`)).rows[0].count).toBe(1);
    const restoredWorkspace = await new ScopeWorkspaceQueries(drizzle({ client: appPool, schema })).snapshot(project.projectId);
    expect(restoredWorkspace.items.find(row => row.revisionId === imported.revisionId)?.lastChange).toMatchObject({ sourceType: "LEGACY_IMPORT" });
    // A retained failed-verification target must already have revoked restore defaults.
    const failedTarget = `scopesigma_restore_fail_${id}`;
    const originalMetadata = await readFile(backup.metadataPath, "utf8");
    try {
      const invalid = JSON.parse(originalMetadata);
      invalid.manifest.schemaSha256 = "b".repeat(64);
      invalid.manifestSha256 = fingerprint(invalid.manifest);
      await writeFile(backup.metadataPath, JSON.stringify(invalid));
      await expect(restoreBackup({ dumpPath: backup.dumpPath, adminConnectionString: targetAdminUrl, applicationConnectionString: applicationUrl, targetDatabase: failedTarget })).rejects.toThrow("retained for investigation");
      const retained = new Client({ connectionString: databaseConnection(targetAdminUrl, failedTarget) });
      await retained.connect();
      try {
        expect((await retained.query(`select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          where p.oid in ('public.admin_purge_project(uuid,uuid,text,bigint,jsonb,text,bigint,text,uuid,text)'::regprocedure,'public.project_purge_authorized(uuid)'::regprocedure)
          and a.grantee=0 and a.privilege_type='EXECUTE'`)).rows).toEqual([]);
      } finally { await retained.end(); }
    } finally { await writeFile(backup.metadataPath, originalMetadata); }
    // pg_restore can commit successfully and still be rejected by our warning
    // policy. Harden this retained target before propagating the tool failure.
    const wrapper = await mkdtemp(path.join(tmpdir(), "scopesigma-restore-warning-"));
    const originalPath = process.env.PATH;
    const realRestore = (await promisify(execFile)("which", ["pg_restore"])).stdout.trim();
    const warningTarget = `scopesigma_restore_warn_${id}`;
    try {
      await writeFile(path.join(wrapper, "pg_restore"), `#!/bin/sh\n"${realRestore}" "$@"\nresult=$?\ncase " $* " in *" --dbname "*) echo 'Synthetic post-restore warning' >&2;; esac\nexit "$result"\n`);
      await chmod(path.join(wrapper, "pg_restore"), 0o700);
      process.env.PATH = `${wrapper}:${originalPath}`;
      await expect(restoreBackup({ dumpPath: backup.dumpPath, adminConnectionString: targetAdminUrl, applicationConnectionString: applicationUrl, targetDatabase: warningTarget })).rejects.toThrow("retained for investigation");
    } finally { process.env.PATH = originalPath; await rm(wrapper, { recursive: true, force: true }); }
    const warned = new Client({ connectionString: databaseConnection(targetAdminUrl, warningTarget) });
    await warned.connect();
    try {
      expect((await warned.query(`select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        where p.oid in ('public.admin_purge_project(uuid,uuid,text,bigint,jsonb,text,bigint,text,uuid,text)'::regprocedure,'public.project_purge_authorized(uuid)'::regprocedure)
        and a.grantee=0 and a.privilege_type='EXECUTE'`)).rows).toEqual([]);
    } finally { await warned.end(); }
    const restoredService = new ProjectService(drizzle({ client: appPool, schema }));
    await restoredService.createProject({ actor, requestId: newUuidV7(), code: "AFTER-RESTORE", name: "Verified restricted-role write" });
    const appRoleName = decodeURIComponent(new URL(applicationUrl).username);
    const roleHash = (await targetAdmin.query("select rolpassword from pg_authid where rolname=$1", [appRoleName])).rows[0].rolpassword;
    const wrongPassword = new URL(databaseConnection(applicationUrl, targetName)); wrongPassword.password = "incorrect-recovery-test-password";
    await expect(provisionApplicationRole(databaseConnection(targetAdminUrl, targetName), wrongPassword.toString(), { preserveExistingRole: true })).rejects.toThrow("password was not changed");
    await provisionApplicationRole(databaseConnection(targetAdminUrl, targetName), databaseConnection(applicationUrl, targetName), { preserveExistingRole: true });
    expect((await targetAdmin.query("select rolpassword from pg_authid where rolname=$1", [appRoleName])).rows[0].rolpassword === roleHash).toBe(true);
    await expect(restoreBackup({ dumpPath: backup.dumpPath, adminConnectionString: targetAdminUrl, applicationConnectionString: applicationUrl, targetDatabase: targetName })).rejects.toThrow("already exists");
    expect(Number((await appPool.query("select count(*) from projects")).rows[0].count)).toBe(2);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "proof.json"), JSON.stringify({ status: "PASS", createdAt: new Date().toISOString(),
      sourceDatabase: sourceName, targetDatabase: targetName, differentPostgresInstances: true, restrictedRoleCapture: true, concurrentWriteExcluded: true,
      existingTargetRefused: true, restrictedRoleReadWritePassed: true, historicalRewriteDenied: true, existingRolePasswordUnchanged: true,
      differentRendererAccepted: true, tamperedStoredReportSourceRejected: true,
      baselineCount: 2, reportCount: 5, receiptPath: result.receiptPath }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } finally { vi.restoreAllMocks(); await appPool?.end(); await pool?.end(); await sourceAdmin.end(); await targetAdmin.end(); }
});
