import { assertRecoveryEnvironment } from "@/verification/recovery-environment";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newUuidV7 } from "@/shared/uuid";
import { provisionApplicationRole, provisionPurgeRole, purgeRoleConnection } from "../../scripts/ops/application-role";
import { databaseConnection, verifyApplicationRecoveryRole, verifyPurgeRecoveryRole, revokePublicPurgeFunctions } from "../../scripts/ops/database-recovery";
import { migrateDatabase } from "../../scripts/ops/database-support";
import { quoteIdentifier } from "../../scripts/ops/recovery-manifest";

describe.sequential("required 0013 recovery application grants", () => {
  let owner: Client, applicationUrl: string, purgeUrl: string, role: string;
  beforeAll(async () => {
    const { targetAdmin, application } = assertRecoveryEnvironment(process.env);
    const adminUrl = targetAdmin.href, requestedApp = application.href;
    const name = `scopesigma_restore_grants_${newUuidV7().replaceAll("-", "")}`;
    const admin = new Client({ connectionString: adminUrl }); await admin.connect();
    try { await admin.query(`create database ${quoteIdentifier(name)} template template0`); }
    finally { await admin.end(); }
    const targetUrl = databaseConnection(adminUrl, name);
    applicationUrl = databaseConnection(requestedApp, name);
    role = decodeURIComponent(new URL(applicationUrl).username);
    await migrateDatabase(targetUrl);
    await provisionApplicationRole(targetUrl, applicationUrl, { preserveExistingRole: true });
    purgeUrl = purgeRoleConnection(targetUrl);
    await provisionPurgeRole(targetUrl, purgeUrl, { preserveExistingRole: true });
    owner = new Client({ connectionString: targetUrl }); await owner.connect();
  });
  afterAll(async () => { await owner?.end(); });
  it("diagnosis app role can insert/read/prune but cannot directly delete", async () => {
    const app = new Client({ connectionString: applicationUrl }); await app.connect();
    try {
      await expect(app.query("delete from public.diagnostic_events")).rejects.toMatchObject({ code: "42501" });
      await expect(app.query("update public.diagnostic_events set message='changed'")).rejects.toMatchObject({ code: "42501" });
      await expect(app.query("truncate public.diagnostic_events")).rejects.toMatchObject({ code: "42501" });
      await expect(app.query("select public.diagnostic_events_prune()")).resolves.toBeDefined();
    } finally { await app.end(); }
  });
  it.each([
    { privilege: "UPDATE (hidden)", object: "table public.projects", missing: "UPDATE on projects.hidden" },
    { privilege: "SELECT", object: "table public.admin_project_purges", missing: "SELECT on admin_project_purges" },
  ])("refuses recovery without $missing", async ({ privilege, object, missing }) => {
    expect(await verifyApplicationRecoveryRole(applicationUrl)).toBe(role);
    await owner.query(`revoke ${privilege} on ${object} from ${quoteIdentifier(role)}`);
    try { await expect(verifyApplicationRecoveryRole(applicationUrl)).rejects.toThrow(`missing required ${missing}`); }
    finally { await owner.query(`grant ${privilege} on ${object} to ${quoteIdentifier(role)}`); }
    expect(await verifyApplicationRecoveryRole(applicationUrl)).toBe(role);
  });
  it("rejects extra vocabulary identity updates and missing revision insert grants", async () => {
    await owner.query(`grant update(original_name) on tags to ${quoteIdentifier(role)}`);
    try { await expect(verifyApplicationRecoveryRole(applicationUrl)).rejects.toThrow("guarded mirrors"); }
    finally { await owner.query(`revoke update(original_name) on tags from ${quoteIdentifier(role)}`); }
    await owner.query(`revoke insert on tag_revisions from ${quoteIdentifier(role)}`);
    try { await expect(verifyApplicationRecoveryRole(applicationUrl)).rejects.toThrow("append-only"); }
    finally { await owner.query(`grant insert on tag_revisions to ${quoteIdentifier(role)}`); }
    expect(await verifyApplicationRecoveryRole(applicationUrl)).toBe(role);
  });
  it("requires the exact Entra profile and session UPDATE grants", async () => {
    await owner.query(`grant update(name) on users to ${quoteIdentifier(role)}`);
    try { await expect(verifyApplicationRecoveryRole(applicationUrl)).rejects.toThrow("Entra UPDATE grants"); }
    finally { await owner.query(`revoke update(name) on users from ${quoteIdentifier(role)}`); }
    await owner.query(`revoke update(end_reason) on user_sessions from ${quoteIdentifier(role)}`);
    try { await expect(verifyApplicationRecoveryRole(applicationUrl)).rejects.toThrow("Entra UPDATE grants"); }
    finally { await owner.query(`grant update(end_reason) on user_sessions to ${quoteIdentifier(role)}`); }
    await owner.query(`revoke update(upn) on users from ${quoteIdentifier(role)}`);
    try { await expect(verifyApplicationRecoveryRole(applicationUrl)).rejects.toThrow("Entra UPDATE grants"); }
    finally { await owner.query(`grant update(upn) on users to ${quoteIdentifier(role)}`); }
    expect(await verifyApplicationRecoveryRole(applicationUrl)).toBe(role);
  });
  it("rejects app EXECUTE, unexpected overloads, unrelated callers, purge table/sequence/other-function privileges and membership", async () => {
    const signature = "public.admin_purge_project(uuid,uuid,text,bigint,jsonb,text,bigint,text,uuid,text)", purgeRole = decodeURIComponent(new URL(purgeUrl).username);
    const unrelated = `unrelated_${newUuidV7().replaceAll("-", "")}`;
    await owner.query(`create role "${unrelated}" nologin`);
    expect(await verifyPurgeRecoveryRole(purgeUrl)).toBe(purgeRole);
    for (const [grant, revoke, verify, message] of [
      [`grant execute on function ${signature} to public`, `revoke execute on function ${signature} from public`, () => verifyApplicationRecoveryRole(applicationUrl), "PUBLIC must not"],
      [`grant execute on function ${signature} to "${role}"`, `revoke execute on function ${signature} from "${role}"`, () => verifyApplicationRecoveryRole(applicationUrl), "must not execute"],
      [`grant execute on function ${signature} to "${unrelated}"`, `revoke execute on function ${signature} from "${unrelated}"`, () => verifyPurgeRecoveryRole(purgeUrl), "Only the purge login"],
      [`grant select on projects to "${purgeRole}"`, `revoke select on projects from "${purgeRole}"`, () => verifyPurgeRecoveryRole(purgeUrl), "table, sequence"],
      [`grant select(id) on projects to "${purgeRole}"`, `revoke select(id) on projects from "${purgeRole}"`, () => verifyPurgeRecoveryRole(purgeUrl), "table, sequence"],
      [`grant usage on sequence drizzle.__drizzle_migrations_id_seq to "${purgeRole}"`, `revoke usage on sequence drizzle.__drizzle_migrations_id_seq from "${purgeRole}"`, () => verifyPurgeRecoveryRole(purgeUrl), "table, sequence"],
      [`grant execute on function public.project_purge_authorized(uuid) to "${purgeRole}"`, `revoke execute on function public.project_purge_authorized(uuid) from "${purgeRole}"`, () => verifyPurgeRecoveryRole(purgeUrl), "only admin_purge_project"],
      [`revoke execute on function ${signature} from "${purgeRole}"`, `grant execute on function ${signature} to "${purgeRole}"`, () => verifyPurgeRecoveryRole(purgeUrl), "required EXECUTE"],
      [`grant "${unrelated}" to "${purgeRole}"`, `revoke "${unrelated}" from "${purgeRole}"`, () => verifyPurgeRecoveryRole(purgeUrl), "membership"],
      [`grant "${purgeRole}" to "${unrelated}"`, `revoke "${purgeRole}" from "${unrelated}"`, () => verifyPurgeRecoveryRole(purgeUrl), "membership"],
      ["create function public.admin_purge_project() returns void language sql as 'select'", "drop function public.admin_purge_project()", () => verifyApplicationRecoveryRole(applicationUrl), "Unexpected"],
      ["create function public.admin_purge_project() returns void language sql as 'select'", "drop function public.admin_purge_project()", () => revokePublicPurgeFunctions(purgeUrl), "Unexpected"],
    ] as const) {
      await owner.query(grant);
      try { await expect(verify()).rejects.toThrow(message); }
      finally { await owner.query(revoke); }
    }
    await owner.query(`set role "${unrelated}"`);
    try { await expect(owner.query(`select public.admin_purge_project($1,$2,'TEST',1,'{}','synthetic.dump',1,$3,$4,'SYNTHETIC')`, [newUuidV7(), newUuidV7(), "a".repeat(64), newUuidV7()])).rejects.toMatchObject({ code: "42501" }); }
    finally { await owner.query("reset role"); }
    await owner.query(`drop role "${unrelated}"`);
  });

});
