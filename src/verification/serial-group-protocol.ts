import { libpqConnectionOverrides } from "../config/verification-database-url";

export const serialGroupName = /^[a-z][a-z0-9-]{0,31}$/;
export const sharedDatabaseCredential = new RegExp(`DATABASE_URL$|DATABASE_ADMIN_URL$|^UNIT_SERIAL_.*_ADMIN_URL$|^(?:${libpqConnectionOverrides.join("|")}|PGUSER|PGPASSWORD)$|^RECOVERY_.*_URL$|^(?:(?:APP|ADMIN|PURGE)_DB|POSTGRES)_(?:USER|PASSWORD)$`);

/** The worker setup redirects these keys to its clone. */
export const workerDatabaseUrls = ["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL", "DATABASE_URL", "APPLICATION_DATABASE_URL", "PURGE_DATABASE_URL"] as const;
export const clusterUrlKeys = ["DATABASE_ADMIN_URL", ...workerDatabaseUrls] as const;
const clusterRoleKeys = ["PURGE_DB_USER", "PURGE_DB_PASSWORD"] as const;
export type ClusterDatabaseKey = typeof clusterUrlKeys[number] | typeof clusterRoleKeys[number];
export const clusterDatabaseKeys: ReadonlySet<string> = new Set([...clusterUrlKeys, ...clusterRoleKeys]);

export const serialGroupHost = (name: string) => `unit-${name}-postgres`;
export const serialGroupAdminVariable = (name: string) => `UNIT_SERIAL_${name.replaceAll("-", "_").toUpperCase()}_ADMIN_URL`;

export const fixedDatabaseName = /\b(?:scopesigma|scopedelta)_[a-z0-9_]+\b/g;
