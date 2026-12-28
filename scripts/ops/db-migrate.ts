import { PRODUCT_NAME } from "../../src/shared/product-name";
import "dotenv/config";

import { readDatabaseEnvironment } from "../../src/config/environment";
import { migrateDatabase } from "./database-support";
import { provisionApplicationRole, provisionPurgeRole } from "./application-role";
import { migrationConfiguration } from "./migration-configuration";

const { DATABASE_URL } = readDatabaseEnvironment();
const { applicationUrl, purgeUrl } = migrationConfiguration({ ...process.env, DATABASE_URL });

await migrateDatabase(DATABASE_URL);
await provisionApplicationRole(DATABASE_URL, applicationUrl);
await provisionPurgeRole(DATABASE_URL, purgeUrl);
console.info(`${PRODUCT_NAME} migrations applied successfully.`);
