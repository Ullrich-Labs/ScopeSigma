import type { FullConfig } from "@playwright/test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import browserSetup from "../../tests/e2e/global-setup";
import acceptanceSetup from "../../tests/e2e/v0-acceptance/global-setup";

const mocks = vi.hoisted(() => ({ mkdir: vi.fn(), writeFile: vi.fn(), recreate: vi.fn() }));
vi.mock("node:fs/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  mkdir: mocks.mkdir,
  writeFile: mocks.writeFile,
}));
vi.mock("../../scripts/ops/database-support", () => ({
  migrateDatabase: vi.fn(),
  recreateVerificationDatabase: mocks.recreate,
}));
vi.mock("./browser-isolation", async importOriginal => ({
  ...await importOriginal<typeof import("./browser-isolation")>(),
  lowerBrowserPriority: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recreate.mockRejectedValue(new Error("Database recreation reached"));
  vi.stubEnv("V0_ACCEPTANCE_RESERVATION", undefined);
  vi.stubEnv("E2E_GROUPS", undefined);
  vi.stubEnv("SCOPESIGMA_COMPOSE_PROJECT", "scopesigma-dev-test");
  for (const [name, user, database] of [
    ["DATABASE_ADMIN_URL", "owner", "postgres"],
    ["E2E_DATABASE_URL", "owner", "scopesigma_seeded_e2e"],
    ["E2E_APP_DATABASE_URL", "app", "scopesigma_seeded_e2e"],
    ["E2E_FRESH_DATABASE_URL", "owner", "scopesigma_fresh_e2e"],
    ["E2E_FRESH_APP_DATABASE_URL", "app", "scopesigma_fresh_e2e"],
  ] as const) vi.stubEnv(name, `postgresql://${user}:secret@postgres:5432/${database}`);
});

afterEach(() => vi.unstubAllEnvs());

it.each([
  ["set", "9999", "PGPORT to be unset"],
  ["unset", undefined, "E2E_FRESH_DATABASE_URL on postgres:5432"],
] as const)("rejects a port-less fresh acceptance database with PGPORT %s before reserving evidence or recreating the database", async (_label, port, message) => {
  vi.stubEnv("E2E_FRESH_DATABASE_URL", "postgresql://owner:secret@postgres/scopesigma_fresh_e2e");
  vi.stubEnv("PGPORT", port);

  await expect(acceptanceSetup()).rejects.toThrow(message);
  expect(mocks.mkdir).not.toHaveBeenCalled();
  expect(mocks.writeFile).not.toHaveBeenCalled();
  expect(mocks.recreate).not.toHaveBeenCalled();
});

it("rejects a port-less seeded application URL before recreating either browser database", async () => {
  vi.stubEnv("E2E_APP_DATABASE_URL", "postgresql://app:secret@postgres/scopesigma_seeded_e2e");

  await expect(browserSetup({ workers: 1, metadata: {} } as FullConfig)).rejects.toThrow("E2E_APP_DATABASE_URL on postgres:5432");
  expect(mocks.recreate).not.toHaveBeenCalled();
});

it.each([
  ["E2E_APP_DATABASE_URL", "scopesigma_seeded_e2e"],
  ["E2E_FRESH_APP_DATABASE_URL", "scopesigma_fresh_e2e"],
])("rejects %s naming a different database before recreating either browser database", async (variable, database) => {
  vi.stubEnv(variable, "postgresql://app:secret@postgres:5432/scopesigma_other_e2e");

  await expect(browserSetup({ workers: 1, metadata: {} } as FullConfig))
    .rejects.toThrow(`${variable} on postgres:5432/${database}`);
  expect(mocks.recreate).not.toHaveBeenCalled();
});

it.each([
  ["", "scopesigma_seeded_e2e"],
  ["fresh-server", "scopesigma_fresh_e2e"],
] as const)("starts database setup with E2E_GROUPS=%j on %s", async (groups, firstDatabase) => {
  vi.stubEnv("E2E_GROUPS", groups);

  await expect(browserSetup({ workers: 1, metadata: {} } as FullConfig)).rejects.toThrow("Database recreation reached");
  expect(mocks.recreate).toHaveBeenCalledExactlyOnceWith({
    adminConnectionString: "postgresql://owner:secret@postgres:5432/postgres",
    targetConnectionString: "postgresql://owner:secret@postgres:5432/" + firstDatabase,
  });
});

it("rejects an unknown isolated group before rebuilding a database", async () => {
  vi.stubEnv("E2E_GROUPS", "wrong-group");

  await expect(browserSetup({ workers: 1, metadata: {} } as FullConfig)).rejects.toThrow("Unknown browser isolation group: wrong-group");
  expect(mocks.recreate).not.toHaveBeenCalled();
});
