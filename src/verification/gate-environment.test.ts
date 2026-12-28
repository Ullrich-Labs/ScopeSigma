import { expect, it } from "vitest";
import { e2eGateEnvironment } from "./gate-environment";

const environment = {
  NODE_ENV: "test" as const,
  E2E_APP_DATABASE_URL: "postgresql://unit_app:private@postgres:5432/browser",
  E2E_FRESH_APP_DATABASE_URL: "postgresql://unit_app:private@postgres:5432/fresh",
  PURGE_DB_USER: "unit_purge", PURGE_DB_PASSWORD: "purge-private",
};

it("allocates distinct browser role names per full-gate run without changing its input", () => {
  const a = e2eGateEnvironment(environment, "a".repeat(32)), b = e2eGateEnvironment(environment, "b".repeat(32));
  expect(new URL(a.E2E_APP_DATABASE_URL!).username).not.toBe(new URL(b.E2E_APP_DATABASE_URL!).username);
  expect(a.PURGE_DB_USER).not.toBe(b.PURGE_DB_USER);
  expect(environment.PURGE_DB_USER).toBe("unit_purge");
  expect(a.PURGE_DB_PASSWORD).toBe("purge-private");
});

it.each(["E2E_APP_DATABASE_URL", "E2E_FRESH_APP_DATABASE_URL"])("refuses a credential query override in %s that would bypass the dedicated login", variable => {
  expect(() => e2eGateEnvironment({ ...environment, [variable]: `${environment.E2E_APP_DATABASE_URL}?user=unit_app` }, "a".repeat(32))).toThrow("override credentials");
});
