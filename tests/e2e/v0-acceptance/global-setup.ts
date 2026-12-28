import { spawn } from "node:child_process";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { childEnvironment } from "../../../scripts/ops/child-environment";
import { migrateDatabase, recreateVerificationDatabase } from "../../../scripts/ops/database-support";
import { provisionApplicationRole } from "../../../scripts/ops/application-role";
import { validateVerificationDatabaseUrl } from "../../../src/config/verification-database-url";
import { evidenceDirectory } from "./settings";

/** A fresh, synthetic-only database; never seeds or selects DEMO/TOUR/live projects. */
export default async function acceptanceSetup() {
  const environment = process.env;
  if (!environment.SCOPESIGMA_COMPOSE_PROJECT?.startsWith("scopesigma-dev-")) {
    throw new Error("Acceptance requires the isolated quality container and its dedicated fresh verification database.");
  }
  const freshDatabase = "scopesigma_fresh_e2e";
  const adminConnectionString = validateVerificationDatabaseUrl(environment, "DATABASE_ADMIN_URL", "postgres", "postgres").url.toString();
  const targetConnectionString = validateVerificationDatabaseUrl(environment, "E2E_FRESH_DATABASE_URL", "postgres", freshDatabase).url.toString();
  const applicationUrl = validateVerificationDatabaseUrl(environment, "E2E_FRESH_APP_DATABASE_URL", "postgres", freshDatabase).url.toString();
  Object.assign(environment, {
    DATABASE_ADMIN_URL: adminConnectionString,
    E2E_FRESH_DATABASE_URL: targetConnectionString,
    E2E_FRESH_APP_DATABASE_URL: applicationUrl,
  });
  // Atomic reservation precedes every database operation. An existing directory
  // (even an empty or partial prior run) is never adopted or overwritten.
  await mkdir(dirname(evidenceDirectory), { recursive: true });
  await mkdir(evidenceDirectory);
  const reservation = crypto.randomUUID();
  await writeFile(resolve(evidenceDirectory, "reservation.json"), JSON.stringify({ reservation, reservedAt: new Date().toISOString() }), { flag: "wx" });
  process.env.V0_ACCEPTANCE_RESERVATION = reservation;
  await recreateVerificationDatabase({ adminConnectionString, targetConnectionString });
  await migrateDatabase(targetConnectionString);
  await provisionApplicationRole(targetConnectionString, applicationUrl);
  await mkdir(resolve(".next/standalone/.next"), { recursive: true });
  await cp(resolve(".next/static"), resolve(".next/standalone/.next/static"), { recursive: true });
  await cp(resolve("public"), resolve(".next/standalone/public"), { recursive: true });
  const server = spawn(process.execPath, ["--require", resolve(".next/standalone/.server-hooks/node-response-headers.js"), resolve(".next/standalone/server.js")], {
    env: { ...childEnvironment(), DATABASE_URL: applicationUrl, SCOPESIGMA_ADMIN_PASSWORD_HASH: "", PURGE_DATABASE_URL: "", HOSTNAME: "127.0.0.1", PORT: "3102", PLAYWRIGHT_TEST: "1" },
    stdio: "inherit",
  });
  const stop = async () => {
    if (server.exitCode !== null) return;
    const exited = new Promise<void>(done => server.once("exit", () => done()));
    server.kill("SIGTERM");
    await exited;
  };
  try {
    const deadline = Date.now() + 120_000;
    while (true) {
      if (server.exitCode !== null) throw new Error(`Acceptance server exited: ${server.exitCode}`);
      const response = await fetch("http://127.0.0.1:3102/api/health").catch(() => null);
      if (response?.ok) break;
      if (Date.now() >= deadline) throw new Error("Acceptance server startup timed out.");
      await delay(200);
    }
    return stop;
  } catch (error) { await stop(); throw error; }
}
