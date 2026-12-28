import { reviseSyntheticRoot } from "../../src/application/synthetic-root";
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { BaselineService } from "../../src/application/baseline-service";
import type { ScopeSigmaDatabase } from "../../src/db/client";
import { startEntraSession, verifiedSession } from "../../src/application/auth/session";
import { ProjectAccessGrantService } from "../../src/application/project-access";
import { setProjectTemplate } from "../../src/application/project-template-service";
import { ProjectService } from "../../src/application/project-service";
import { validateVerificationDatabaseUrl } from "../../src/config/verification-database-url";
import * as schema from "../../src/db/schema";
import { newUuidV7 } from "../../src/shared/uuid";
import { browserGroupDatabaseUrl } from "../../src/verification/browser-isolation";

export async function seedOwnerlessTakeover() {
  const tenantId = process.env.E2E_ENTRA_TENANT_ID;
  if (!tenantId) throw new Error("The isolated Entra fixture tenant is required.");
  const { url } = validateVerificationDatabaseUrl(process.env, "E2E_APP_DATABASE_URL", "postgres");
  const pool = new Pool({ connectionString: browserGroupDatabaseUrl(url.toString(), "entra-auth") });
  try {
    const db = drizzle({ client: pool, schema });
    const local = new ProjectService(db);
    const operator = await local.ensureLocalUser({ externalKey: "entra-browser-operator", name: "Fixture operator" });
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const code = `ACCESS-OWNERLESS-${suffix}`;
    const candidate = `Takeover candidate ${suffix}`;
    await local.createProject({ requestId: newUuidV7(), code, name: "Ownerless browser fixture",
      actor: { ...operator, assurance: "LOCAL_UNVERIFIED" } });
    await startEntraSession(db, { tenantId, objectId: newUuidV7(), name: candidate,
      email: `takeover-${suffix.toLowerCase()}@example.test`, emailSource: "email", sid: null, invitationAddresses: [] });
    return { code, candidate };
  } finally {
    await pool.end();
  }
}

export async function seedBrowserAccess(db: ScopeSigmaDatabase, identity: { tenantId: string; objectId: string }) {
  async function fixtureActor(objectId: string, name: string, email: string) {
    const token = await startEntraSession(db, { tenantId: identity.tenantId, objectId, name, email, emailSource: "email", sid: null, invitationAddresses: [] });
    const user = (await verifiedSession(db, token, identity.tenantId))!;
    return { userId: user.userId, assurance: "ENTRA_VERIFIED" as const };
  }
  const member = await fixtureActor(identity.objectId, "Synthetic Entra Member", "member@example.test");
  const local = new ProjectService(db);
  const operator = await local.ensureLocalUser({ externalKey: "entra-browser-operator", name: "Fixture operator" });
  await new ProjectAccessGrantService(db).grantAdmin(member.userId, { ...operator, assurance: "LOCAL_UNVERIFIED" });
  const owner = await fixtureActor(newUuidV7(), "Synthetic Owner", "owner@example.test");
  const access = { mode: "entra", userId: owner.userId } as const;
  const projects = new ProjectService(db, { access });
  for (const [role, code, name] of [
    ["EDITOR", "ACCESS-EDITOR", "Entra editing project"],
    ["VIEWER", "ACCESS-VIEWER", "Entra read-only project"],
  ] as const) {
    const created = await projects.createProject({ requestId: newUuidV7(), code, name, actor: owner });
    await reviseSyntheticRoot(projects, { projectId: created.projectId, changeSetId: created.bootstrapChangeSetId,
      requestId: newUuidV7(), patch: { title: role === "VIEWER" ? "Read-only copy source" : "Copy destination group" }, actor: owner });
    await new ProjectAccessGrantService(db).grant(access, { projectId: created.projectId, userId: member.userId, role });
  }

  const template = await projects.createProject({ requestId: newUuidV7(), code: "ACCESS-Z-TEMPLATE",
    name: "Synthetic template visible to the directory", actor: owner });
  await setProjectTemplate(db, access, { projectId: template.projectId, requestId: newUuidV7(),
    isTemplate: true, baseRevisionId: null, actor: owner });

  const inaccessible = await projects.createProject({ requestId: newUuidV7(), code: "ACCESS-PRIVATE",
    name: "Synthetic private report project", actor: owner });
  const projectId = inaccessible.projectId;
  await reviseSyntheticRoot(projects, { projectId, requestId: newUuidV7(), actor: owner,
    changeSetId: inaccessible.bootstrapChangeSetId, patch: { title: "Private report fixture" } });
  const baselines = new BaselineService(db);
  const first = await baselines.createBaseline({ projectId, actor: owner, name: "First private baseline" }, access);
  await projects.createChangeSet({ projectId, requestId: newUuidV7(), actor: owner, code: "PRIVATE-REPORT",
    reasonCode: "OTHER", internalReason: "Create the second private report snapshot.", sourceType: "SYSTEM" });
  const second = await baselines.createBaseline({ projectId, actor: owner, name: "Second private baseline" }, access);
  const query = new URLSearchParams({ a: first.baselineId, b: second.baselineId, metric: "EXPECTED_EFFORT" });
  return `/projects/${projectId}/baselines/report?${query}`;
}
