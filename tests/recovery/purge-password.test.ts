import { assertRecoveryEnvironment } from "@/verification/recovery-environment";
import path from "node:path";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { newUuidV7 } from "@/shared/uuid";
import { createBackup, databaseConnection, restoreBackup, verifyPurgeRecoveryRole } from "../../scripts/ops/database-recovery";
import { migrateDatabase } from "../../scripts/ops/database-support";

describe.sequential("restore purge-password preflight", () => {
  let dumpPath: string, targetAdmin: Client, targetAdminUrl: string, applicationUrl: string;
  const id = () => newUuidV7().replaceAll("-", "");
  beforeAll(async () => {
    const recovery = assertRecoveryEnvironment(process.env);
    const sourceAdminUrl = recovery.sourceAdmin.href;
    targetAdminUrl = recovery.targetAdmin.href;
    applicationUrl = recovery.application.href;
    const sourceAdmin = new Client({ connectionString: sourceAdminUrl });
    targetAdmin = new Client({ connectionString: targetAdminUrl });
    await sourceAdmin.connect(); await targetAdmin.connect();
    const sourceName = `scopesigma_password_proof_${id()}`;
    try { await sourceAdmin.query(`create database "${sourceName}" template template0`); }
    finally { await sourceAdmin.end(); }
    const sourceUrl = databaseConnection(sourceAdminUrl, sourceName);
    await migrateDatabase(sourceUrl);
    const backup = await createBackup({ connectionString: sourceUrl,
      directory: path.resolve(process.env.BACKUP_DIRECTORY ?? ".tmp/recovery-proof", sourceName), sourceRevision: "SYNTHETIC", sourceDirty: "true" });
    dumpPath = backup.dumpPath;
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => { await targetAdmin?.end(); });
  const options = (targetDatabase: string) => ({ dumpPath, targetDatabase,
    adminConnectionString: targetAdminUrl, applicationConnectionString: applicationUrl });
  const purgeConnection = (password: string) => {
    const url = new URL(targetAdminUrl);
    url.username = `purge_password_${id()}`; url.password = password;
    return url.href;
  };
  it.each([
    { password: "", allowance: "false" }, { password: "", allowance: "true" },
    ...["scopesigma_purge_local_only", "%73copesigma_purge_local_only", "scopesigma%5Fpurge%5Flocal%5Fonly"].map(password => ({ password, allowance: "false" })),
  ])("refuses $password (allowance $allowance) without creating the target database or role", async ({ password, allowance }) => {
    vi.stubEnv("SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS", allowance);
    const target = `scopesigma_restore_password_${id()}`, purgeUrl = purgeConnection(password);
    await expect(restoreBackup({ ...options(target), purgeConnectionString: purgeUrl })).rejects.toThrow(password ? "published purge password" : "nonempty purge password");
    expect((await targetAdmin.query("select 1 from pg_database where datname=$1", [target])).rows).toEqual([]);
    expect((await targetAdmin.query("select 1 from pg_roles where rolname=$1", [new URL(purgeUrl).username])).rows).toEqual([]);
  });
  it("also refuses published environment credentials before target creation", async () => {
    vi.stubEnv("SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS", "false");
    vi.stubEnv("PURGE_DB_PASSWORD", "scopesigma_purge_local_only");
    const target = `scopesigma_restore_password_${id()}`;
    await expect(restoreBackup(options(target))).rejects.toThrow("published purge password");
    expect((await targetAdmin.query("select 1 from pg_database where datname=$1", [target])).rows).toEqual([]);
  });
  it.each(["scopesigma_purge_local_only", "%73copesigma_purge_local_only"])("restores and provisions the decoded local password with explicit allowance: %s", async password => {
    vi.stubEnv("SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS", "true");
    const target = `scopesigma_restore_allowed_${id()}`, purgeUrl = purgeConnection(password);
    const result = await restoreBackup({ ...options(target), purgeConnectionString: purgeUrl });
    expect(result.receipt.status).toBe("PASS");
    expect(await verifyPurgeRecoveryRole(databaseConnection(purgeUrl, target))).toBe(new URL(purgeUrl).username);
  });
});
