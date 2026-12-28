import { migrateDatabase, recreateVerificationDatabase } from "../scripts/ops/database-support";
import { requireDatabaseUrls } from "../src/verification/database-test-optin";
import { provisionApplicationRole, provisionPurgeRole, purgeRoleConnection } from "../scripts/ops/application-role";

export async function prepareVerificationDatabase(
  targetConnectionString = process.env.TEST_DATABASE_URL,
  applicationConnectionString = process.env.APP_TEST_DATABASE_URL,
  adminConnectionString = process.env.DATABASE_ADMIN_URL,
  purgeConnectionString?: string,
) {
  const { DATABASE_ADMIN_URL: admin, TEST_DATABASE_URL: target, APP_TEST_DATABASE_URL: application } = requireDatabaseUrls(
    ["DATABASE_ADMIN_URL", "TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"],
    { DATABASE_ADMIN_URL: adminConnectionString, TEST_DATABASE_URL: targetConnectionString, APP_TEST_DATABASE_URL: applicationConnectionString },
    "Official tests",
  );

  await recreateVerificationDatabase({ adminConnectionString: admin, targetConnectionString: target });
  await migrateDatabase(target);
  await provisionApplicationRole(target, application);
  await provisionPurgeRole(target, purgeConnectionString ?? purgeRoleConnection(target));
}

export default async function setup() {
  await prepareVerificationDatabase();
}
