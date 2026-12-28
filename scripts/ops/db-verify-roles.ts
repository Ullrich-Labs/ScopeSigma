import "dotenv/config";
import { verifyApplicationRecoveryRole, verifyPurgeRecoveryRole } from "./database-recovery";

// Same checks as a verified restore; credentials stay inside the operations container.
try {
  if (process.argv.slice(2).length) throw new Error("db:verify-roles takes no arguments.");
  const applicationUrl = process.env.APPLICATION_DATABASE_URL;
  const ownerUrl = process.env.DATABASE_URL;
  const purgeUser = process.env.PURGE_DB_USER;
  const purgePassword = process.env.PURGE_DB_PASSWORD;
  if (!applicationUrl || !ownerUrl || !purgeUser || !purgePassword) throw new Error("Role verification requires the operations connection configuration.");
  const purgeUrl = new URL(ownerUrl);
  purgeUrl.username = purgeUser;
  purgeUrl.password = purgePassword;
  await verifyApplicationRecoveryRole(applicationUrl);
  await verifyPurgeRecoveryRole(purgeUrl.toString());
  console.info("Restricted application and purge roles verified.");
} catch {
  console.error("Restricted role verification failed; no credentials were printed.");
  process.exitCode = 1;
}
