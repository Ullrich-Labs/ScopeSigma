import { type ClusterDatabaseKey, serialGroupAdminVariable, serialGroupHost, serialGroupName, sharedDatabaseCredential } from "../src/verification/serial-group-protocol";
import { validateVerificationDatabaseUrl } from "../src/config/verification-database-url";

/** No serial group can fall back to the shared suite's connections or backup directory. */
export function serialGroupEnvironment(name: string, resource: string, original: Readonly<Record<string, string | undefined>>, temporary: string) {
  if (!serialGroupName.test(name)) throw new Error("Invalid serial group name.");
  const removed = Object.keys(original).filter(key => sharedDatabaseCredential.test(key));
  const environment: Record<string, string> = { TMPDIR: temporary, TMP: temporary, TEMP: temporary, BACKUP_DIRECTORY: `${temporary}/backups`, PYTHONDONTWRITEBYTECODE: "1" };
  if (resource === "process") return { environment, removed };
  if (resource !== "cluster") throw new Error("Unknown serial group resource.");
  const host = serialGroupHost(name);
  const { url: admin } = validateVerificationDatabaseUrl(original, serialGroupAdminVariable(name), host, "postgres");
  const { url: test, databaseName } = validateVerificationDatabaseUrl(original, "TEST_DATABASE_URL", "postgres");
  const { url: application } = validateVerificationDatabaseUrl(original, "APP_TEST_DATABASE_URL", "postgres");
  if (!original.PURGE_DB_USER || !original.PURGE_DB_PASSWORD) throw new Error(`Missing isolated cluster configuration for ${name}.`);
  const suffix = name.replaceAll("-", "_");
  const database = `${databaseName}_${suffix}`;
  const appRole = `${decodeURIComponent(application.username)}_${suffix}`;
  const purgeRole = `${original.PURGE_DB_USER}_${suffix}`;
  if (![database, appRole, purgeRole].every(value => /^[a-z_][a-z0-9_]{0,62}$/.test(value))) throw new Error("Invalid group database/role identifier.");
  test.hostname = host; test.username = admin.username; test.password = admin.password; test.pathname = `/${database}`;
  application.hostname = host; application.username = appRole; application.pathname = `/${database}`;
  const testUrl = test.href;
  test.username = purgeRole; test.password = original.PURGE_DB_PASSWORD;
  Object.assign(environment, {
    DATABASE_ADMIN_URL: admin.href, TEST_DATABASE_URL: testUrl, APP_TEST_DATABASE_URL: application.href,
    DATABASE_URL: application.href, APPLICATION_DATABASE_URL: application.href, PURGE_DATABASE_URL: test.href,
    PURGE_DB_USER: purgeRole, PURGE_DB_PASSWORD: original.PURGE_DB_PASSWORD,
  } satisfies Record<ClusterDatabaseKey, string>);
  return { environment, removed };
}
