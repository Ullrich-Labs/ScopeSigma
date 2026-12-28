import { afterEach, expect, it, vi } from "vitest";
import { migrationConfiguration } from "../../scripts/ops/migration-configuration";

const credentialQueryError = "Migration connections must not contain user or password query parameters.";
const config = { DATABASE_URL: "postgresql://owner:private@host/scopesigma", APPLICATION_DATABASE_URL: "postgresql://app:private@host:5432/scopesigma", PURGE_DB_USER: "purge", PURGE_DB_PASSWORD: "private", SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS: "false" };
afterEach(() => { vi.unstubAllEnvs(); vi.doUnmock("../../scripts/ops/database-support"); vi.doUnmock("../../scripts/ops/application-role"); vi.resetModules(); });

it.each<Partial<typeof config> & { expectedMessage?: string }>([
  { APPLICATION_DATABASE_URL: "" }, { PURGE_DB_USER: "" }, { PURGE_DB_PASSWORD: "" }, { PURGE_DB_USER: "app" }, { PURGE_DB_USER: "owner" },
  { APPLICATION_DATABASE_URL: "postgresql://app:private@other/scopesigma" }, { APPLICATION_DATABASE_URL: "postgresql://app:private@host:5433/scopesigma" },
  { APPLICATION_DATABASE_URL: "postgresql://app:private@host/other" }, { APPLICATION_DATABASE_URL: "postgresql://app:private@host/scopesigma?host=other" },
  { APPLICATION_DATABASE_URL: "postgresql://owner:private@host/scopesigma" }, { APPLICATION_DATABASE_URL: "postgresql://app@host/scopesigma" },
  { APPLICATION_DATABASE_URL: "postgresql://app:private@[malformed/scopesigma" },
  { PURGE_DB_PASSWORD: "scopesigma_purge_local_only" },
  { PURGE_DB_PASSWORD: "%73copesigma_purge_local_only", expectedMessage: "The published purge password is allowed only with SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS=true in local development or tests." },
  // Match options on both URLs so the destination comparison passes and each credential key reaches the explicit refusal.
  ...["password=", "%75ser="].map(query => ({
    DATABASE_URL: `${config.DATABASE_URL}?${query}`,
    APPLICATION_DATABASE_URL: `${config.APPLICATION_DATABASE_URL}?${query}`,
    expectedMessage: credentialQueryError,
  })),
])("fails invalid provisioning configuration before invoking migration: %j", async ({ expectedMessage, ...invalid }) => {
  for (const [key, value] of Object.entries({ ...config, ...invalid })) vi.stubEnv(key, value);
  const migrate = vi.fn(), app = vi.fn(), purge = vi.fn();
  vi.doMock("../../scripts/ops/database-support", () => ({ migrateDatabase: migrate }));
  vi.doMock("../../scripts/ops/application-role", async importOriginal => ({ ...await importOriginal<object>(), provisionApplicationRole: app, provisionPurgeRole: purge }));
  vi.resetModules();
  const failure = await import("../../scripts/ops/db-migrate").catch(error => error);
  expect(failure).toBeInstanceOf(Error);
  const anyMessage = expect.any(String);
  expect(failure.message).toEqual(expectedMessage ?? anyMessage);
  expect(String(failure)).not.toContain("private"); expect(failure).not.toHaveProperty("input");
  expect(migrate).not.toHaveBeenCalled(); expect(app).not.toHaveBeenCalled(); expect(purge).not.toHaveBeenCalled();
});
it("allows published credentials with the exact local opt-in", async () => {
  for (const [key, value] of Object.entries({ ...config, PURGE_DB_PASSWORD: "scopesigma_purge_local_only", SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS: "true" })) vi.stubEnv(key, value);
  const migrate = vi.fn(), app = vi.fn(), purge = vi.fn();
  vi.doMock("../../scripts/ops/database-support", () => ({ migrateDatabase: migrate }));
  vi.doMock("../../scripts/ops/application-role", async importOriginal => ({ ...await importOriginal<object>(), provisionApplicationRole: app, provisionPurgeRole: purge }));
  vi.resetModules();
  await import("../../scripts/ops/db-migrate");
  expect(migrate).toHaveBeenCalledOnce(); expect(app).toHaveBeenCalledOnce(); expect(purge).toHaveBeenCalledOnce();
});
it("resolves matching destinations before migration, then provisions the distinct roles in order", async () => {
  expect(migrationConfiguration(config)).toEqual({ adminUrl: config.DATABASE_URL, applicationUrl: config.APPLICATION_DATABASE_URL, purgeUrl: "postgresql://purge:private@host/scopesigma" });
  for (const [key, value] of Object.entries(config)) vi.stubEnv(key, value);
  const order: string[] = [];
  vi.doMock("../../scripts/ops/database-support", () => ({ migrateDatabase: vi.fn(async () => { order.push("migrate"); }) }));
  vi.doMock("../../scripts/ops/application-role", async importOriginal => ({ ...await importOriginal<object>(), provisionApplicationRole: vi.fn(async () => { order.push("app"); }), provisionPurgeRole: vi.fn(async () => { order.push("purge"); }) }));
  vi.resetModules();
  await import("../../scripts/ops/db-migrate");
  expect(order).toEqual(["migrate", "app", "purge"]);
});
