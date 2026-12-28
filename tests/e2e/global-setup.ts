import { seedBrowserAccess } from "./entra-access-seed";
import { startMockEntra } from "../support/mock-entra/server";
import type { FullConfig } from "@playwright/test";
import { formatWorkerBudget } from "../../config/playwright.config";
import { browserGroupDatabaseUrl, browserServerSelection, isolatedBrowserGroups, lowerBrowserPriority } from "../../src/verification/browser-isolation";
import { seedLegacyPhaseWorkspace } from "./d089-legacy-seed";
import type { ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { validateVerificationDatabaseUrl } from "../../src/config/verification-database-url";
import * as schema from "../../src/db/schema";
import { migrateDatabase, recreateVerificationDatabase } from "../../scripts/ops/database-support";
import { provisionApplicationRole, provisionPurgeRole, purgeRoleConnection } from "../../scripts/ops/application-role";
import { BROWSER_SEED_POOL_MAX } from "../../src/db/pool-limits";
import { seedBrowserData } from "./seed-data";
import { expectBrowserPortFree, expectBrowserServerReady, spawnBrowserServer, stopBrowserServer } from "./standalone-server";

export default async function globalSetup(config: FullConfig) {
  lowerBrowserPriority();
  console.log(formatWorkerBudget(config.workers, config.metadata.workerBudget));
  const environment = process.env;
  const selection = browserServerSelection(environment.E2E_GROUPS);
  if (environment.GATE_BROWSER_PROJECTS_FILE) {
    await writeFile(environment.GATE_BROWSER_PROJECTS_FILE, JSON.stringify(config.projects.map(project => project.name)) + "\n");
  }
  const admin = validateVerificationDatabaseUrl(environment, "DATABASE_ADMIN_URL", "postgres", "postgres");
  const seeded = validateVerificationDatabaseUrl(environment, "E2E_DATABASE_URL", "postgres");
  const fresh = validateVerificationDatabaseUrl(environment, "E2E_FRESH_DATABASE_URL", "postgres");
  if (fresh.databaseName === seeded.databaseName) throw new Error("E2E_FRESH_DATABASE_URL and E2E_DATABASE_URL must use separate databases.");
  const applicationUrl = validateVerificationDatabaseUrl(environment, "E2E_APP_DATABASE_URL", "postgres", seeded.databaseName).url.toString();
  const freshApplicationUrl = validateVerificationDatabaseUrl(environment, "E2E_FRESH_APP_DATABASE_URL", "postgres", fresh.databaseName).url.toString();
  const adminConnectionString = admin.url.toString();
  const targetConnectionString = seeded.url.toString();
  const freshConnectionString = fresh.url.toString();
  Object.assign(environment, {
    DATABASE_ADMIN_URL: adminConnectionString,
    E2E_DATABASE_URL: targetConnectionString,
    E2E_FRESH_DATABASE_URL: freshConnectionString,
    E2E_APP_DATABASE_URL: applicationUrl,
    E2E_FRESH_APP_DATABASE_URL: freshApplicationUrl,
  });
  if (selection.fresh) {
    await recreateVerificationDatabase({ adminConnectionString, targetConnectionString: freshConnectionString });
    await migrateDatabase(freshConnectionString);
    await provisionApplicationRole(freshConnectionString, freshApplicationUrl);
    // Deliberately no seed calls: the fresh-server spec asserts an empty database.
  }
  await recreateVerificationDatabase({ adminConnectionString, targetConnectionString });
  await migrateDatabase(targetConnectionString);
  await provisionApplicationRole(targetConnectionString, applicationUrl);
  await provisionPurgeRole(targetConnectionString, purgeRoleConnection(targetConnectionString));
  const entraGroup = selection.isolated.find(group => group.name === "entra-auth");
  async function prepareGroupDatabase(group: (typeof isolatedBrowserGroups)[number]) {
    const clone = browserGroupDatabaseUrl(targetConnectionString, group.name);
    const app = browserGroupDatabaseUrl(applicationUrl, group.name);
    await recreateVerificationDatabase({ adminConnectionString, targetConnectionString: clone, templateConnectionString: targetConnectionString });
    // Database-level CONNECT grants are not copied by TEMPLATE.
    await provisionApplicationRole(clone, app);
    await provisionPurgeRole(clone, purgeRoleConnection(clone));
    return app;
  }
  // Entra tests own their project fixtures. Clone before loading the shared demo.
  const entraApplicationUrl = entraGroup && await prepareGroupDatabase(entraGroup);
  await seedLegacyPhaseWorkspace(targetConnectionString);
  const pool = new Pool({ connectionString: applicationUrl, max: BROWSER_SEED_POOL_MAX });
  const seedStarted = performance.now();
  try { await seedBrowserData(drizzle({ client: pool, schema })); } finally { await pool.end(); }
  const seedMs = performance.now() - seedStarted;
  console.log(`M4A synthetic fixture created in ${seedMs.toFixed(0)} ms`);
  if (process.env.BROWSER_EVIDENCE_DIR) {
    await mkdir(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
    await writeFile(resolve(process.env.BROWSER_EVIDENCE_DIR, "fixture-performance.json"), JSON.stringify({ fixture: "SYNTHETIC_POSTGRESQL_3000_LEAVES", seedMs }, null, 2));
  }
  // All seed connections are closed before cloning the shared demo.
  const isolatedServers: [string, number, string?][] = [];
  for (const group of selection.isolated) {
    const app = group.name === "entra-auth" ? entraApplicationUrl! : await prepareGroupDatabase(group);
    if (!group.freshServerPerTest) isolatedServers.push([app, group.port, group.name]);
  }
  await mkdir(resolve(process.cwd(), ".next/standalone/.next"), { recursive: true });
  await cp(resolve(process.cwd(), ".next/static"), resolve(process.cwd(), ".next/standalone/.next/static"), { recursive: true });
  await cp(resolve(process.cwd(), "public"), resolve(process.cwd(), ".next/standalone/public"), { recursive: true });
  const servers: ChildProcess[] = [];
  let mockEntra: Awaited<ReturnType<typeof startMockEntra>> | undefined;
  const stopServers = async () => {
    try { await Promise.all(servers.map(stopBrowserServer)); }
    finally { await mockEntra?.stop(); }
  };
  // Port 3101 belongs to the install-time admin configuration tests.
  const startup: [string, number, string?][] = [[applicationUrl, 3100]];
  if (selection.fresh) startup.push([freshApplicationUrl, 3102]);
  startup.push(...isolatedServers);
  // A stale server could answer the readiness probe before a new child fails to bind.
  await Promise.all(startup.map(([, port]) => expectBrowserPortFree(port)));
  try {
    if (entraGroup && entraApplicationUrl) {
      mockEntra = await startMockEntra(`http://127.0.0.1:${entraGroup.port}`, { browserAccounts: true });
      environment.E2E_ENTRA_TENANT_ID = mockEntra.tenantId;
      const entraPool = new Pool({ connectionString: entraApplicationUrl, max: BROWSER_SEED_POOL_MAX });
      try {
        process.env.E2E_UNGRANTED_REPORT = await seedBrowserAccess(drizzle({ client: entraPool, schema }), mockEntra);
      }
      finally { await entraPool.end(); }
    }
    await Promise.all(startup.map(async ([databaseUrl, port, group]) => {
      // Chromium workers share one socket address on the main test server.
      const serverProcess = spawnBrowserServer(databaseUrl, port, port === 3100 ? String(config.workers) : "", group === "entra-auth" ? mockEntra?.environment : undefined);
      servers.push(serverProcess);
      await expectBrowserServerReady(serverProcess, port);
    }));
  } catch (error) {
    await stopServers();
    throw error;
  }

  return stopServers;
}
