import { browserCloneDatabaseName, unitCloneDatabaseNames } from "../config/verification-database-names";
import { validateVerificationDatabaseUrl } from "../config/verification-database-url";
import { isolatedBrowserGroups } from "./browser-isolation";

/** Validate the shared PostgreSQL endpoints before running verification commands. */
export function validateGateDatabases(environment: Readonly<NodeJS.ProcessEnv>) {
  const groups = [
    ["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"],
    ["CLEAN_DATABASE_URL"],
    ["E2E_DATABASE_URL", "E2E_APP_DATABASE_URL"],
    ["E2E_FRESH_DATABASE_URL", "E2E_FRESH_APP_DATABASE_URL"],
  ] as const;
  const owners = new Map<string, { primary: string; variable: string }>();
  const urls: Record<string, string> = {};
  for (const group of groups) {
    const [primary] = group;
    for (const variable of group) {
      const { url, databaseName } = validateVerificationDatabaseUrl(environment, variable, "postgres");
      urls[variable] = url.href;
      if (databaseName === "postgres" || databaseName === "scopesigma") {
        throw new Error(`Verification gate requires ${variable} to use a disposable database; postgres and scopesigma are reserved.`);
      }
      const owner = owners.get(databaseName);
      if (owner && owner.primary !== primary) {
        throw new Error(`Verification gate requires distinct unit, clean, E2E and fresh databases; ${owner.variable} and ${variable} name the same database.`);
      }
      owners.set(databaseName, owner ?? { primary, variable });
    }
  }
  for (const [base, source] of owners) {
    const unitClones = source.primary === "TEST_DATABASE_URL" ? unitCloneDatabaseNames(base) : undefined;
    const browserClones = source.primary === "E2E_DATABASE_URL"
      ? isolatedBrowserGroups.map(group => browserCloneDatabaseName(base, group.name))
      : [];
    for (const [name, target] of owners) {
      if (name === base) continue;
      if (browserClones.includes(name) || unitClones?.template === name || unitClones?.isWorker(name)) {
        throw new Error(`Verification gate requires ${target.variable} to avoid derived clone database names for ${source.variable}.`);
      }
    }
  }
  const admin = validateVerificationDatabaseUrl(environment, "DATABASE_ADMIN_URL", "postgres", "postgres").url;
  return { admin, urls: { ...urls, DATABASE_ADMIN_URL: admin.href } };
}
