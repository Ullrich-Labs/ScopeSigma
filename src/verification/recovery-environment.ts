import { validateVerificationDatabaseUrl } from "../config/verification-database-url";

/** Fail before any verification command or recovery test opens a connection. */
export function assertRecoveryEnvironment(environment: Readonly<Record<string, string | undefined>>) {
  const project = environment.SCOPESIGMA_COMPOSE_PROJECT ?? "";
  if (project !== project.trim() || !/^scopesigma-dev-[a-z0-9][a-z0-9_-]*$/.test(project)) {
    throw new Error("Recovery verification requires SCOPESIGMA_COMPOSE_PROJECT=scopesigma-dev-* from compose.isolated.yaml; recovery checks cannot be skipped.");
  }
  return {
    sourceAdmin: validateVerificationDatabaseUrl(environment, "RECOVERY_SOURCE_ADMIN_URL", "recovery-source-postgres", "postgres").url,
    targetAdmin: validateVerificationDatabaseUrl(environment, "RECOVERY_TARGET_ADMIN_URL", "recovery-test-postgres", "postgres").url,
    application: validateVerificationDatabaseUrl(environment, "RECOVERY_APPLICATION_URL", "recovery-test-postgres", "postgres").url,
  };
}
