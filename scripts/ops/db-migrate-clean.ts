import "dotenv/config";

import { z } from "zod";

import {
  migrateDatabase,
  recreateVerificationDatabase,
  verifyCurrentSchema,
} from "./database-support";

const cleanEnvironmentSchema = z.object({
  DATABASE_ADMIN_URL: z.string().url(),
  CLEAN_DATABASE_URL: z.string().url(),
});

const environment = cleanEnvironmentSchema.parse(process.env);

const targetDatabase = await recreateVerificationDatabase({
  adminConnectionString: environment.DATABASE_ADMIN_URL,
  targetConnectionString: environment.CLEAN_DATABASE_URL,
});

await migrateDatabase(environment.CLEAN_DATABASE_URL);
await verifyCurrentSchema(environment.CLEAN_DATABASE_URL);

console.info(`Clean migration verified in database ${targetDatabase}.`);
