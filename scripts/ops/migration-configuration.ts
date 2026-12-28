import { databaseConnection, databaseConnectionsMatch } from "../../src/config/database-connections";
import { purgeRoleConnection, validatePurgeRoleConnection } from "./application-role";

/** Resolve and validate all provisioning inputs before any schema mutation. */
export function migrationConfiguration(environment: Record<string, string | undefined>) {
  const adminUrl = environment.DATABASE_URL, applicationUrl = environment.APPLICATION_DATABASE_URL;
  if (!adminUrl || !applicationUrl) throw new Error("DATABASE_URL and APPLICATION_DATABASE_URL are required for migration.");
  const purgeUrl = purgeRoleConnection(adminUrl, environment);
  const connections = [adminUrl, applicationUrl, purgeUrl].map(databaseConnection);
  if (connections.some(connection => !connection || !connection.password || !connection.role)
    || connections.slice(1).some(connection => !/^[a-z][a-z0-9_]{0,62}$/.test(connection!.role))
    || new Set(connections.map(connection => connection?.role)).size !== 3
    || !databaseConnectionsMatch(adminUrl, applicationUrl) || !databaseConnectionsMatch(adminUrl, purgeUrl)) {
    throw new Error("Migration, application and purge connections require matching destinations, distinct valid roles and nonempty passwords.");
  }
  // pg accepts query credentials, while provisioning uses URL userinfo. Refuse
  // both query keys (even empty/encoded ones) before either interpretation is used.
  if ([adminUrl, applicationUrl, purgeUrl].some(value => {
    const query = new URL(value).searchParams;
    return query.has("user") || query.has("password");
  })) throw new Error("Migration connections must not contain user or password query parameters.");
  validatePurgeRoleConnection(adminUrl, purgeUrl, environment);
  return { adminUrl, applicationUrl, purgeUrl };
}
