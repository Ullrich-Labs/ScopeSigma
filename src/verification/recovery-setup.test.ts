import { afterEach, beforeEach, expect, it, vi } from "vitest";
import setup from "../../tests/recovery/setup";

const mocks = vi.hoisted(() => ({ construct: vi.fn(), connect: vi.fn(), query: vi.fn(), end: vi.fn() }));
vi.mock("pg", () => ({ Client: class {
  constructor(options: unknown) { mocks.construct(options); }
  connect = mocks.connect;
  query = mocks.query;
  end = mocks.end;
} }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SCOPESIGMA_COMPOSE_PROJECT", "scopesigma-dev-test");
  vi.stubEnv("RECOVERY_SOURCE_ADMIN_URL", "postgresql://admin:secret@recovery-source-postgres:5432/postgres");
  vi.stubEnv("RECOVERY_TARGET_ADMIN_URL", "postgresql://admin:secret@recovery-test-postgres:5432/postgres");
  vi.stubEnv("RECOVERY_APPLICATION_URL", "postgresql://app:secret@recovery-test-postgres:5432/postgres");
});
afterEach(() => vi.unstubAllEnvs());

it("refuses missing RECOVERY_APPLICATION_URL before connecting or dropping", async () => {
  vi.stubEnv("RECOVERY_APPLICATION_URL", undefined);
  await expect(setup()).rejects.toThrow("RECOVERY_APPLICATION_URL");
  expect(mocks.construct).not.toHaveBeenCalled();
  expect(mocks.query).not.toHaveBeenCalled();
});

it("validates both catalogs, then drops only suite-owned target and source DBs, quoting identifiers and forcing disconnects", async () => {
  const target = `scopesigma_restore_${"b".repeat(32)}`, source = `scopesigma_recovery_proof_${"a".repeat(32)}`;
  mocks.query.mockResolvedValueOnce({ rows: [
    { name: "postgres", isTemplate: false }, { name: "template1", isTemplate: true }, { name: target, isTemplate: false },
  ] }).mockResolvedValueOnce({ rows: [
    { name: "scopesigma", isTemplate: false }, { name: "scopesigma_m2b_test", isTemplate: false },
    { name: source, isTemplate: false },
  ] }).mockResolvedValue({ rows: [] });
  await setup();
  expect(mocks.construct.mock.calls.map(([options]) => new URL(options.connectionString).hostname)).toEqual(["recovery-test-postgres", "recovery-source-postgres"]);
  expect(mocks.query.mock.calls.map(([sql]) => sql.startsWith("drop database") ? sql : "catalog")).toEqual([
    "catalog", "catalog",
    `drop database "${target}" with (force)`,
    `drop database "${source}" with (force)`,
  ]);
  expect(mocks.end).toHaveBeenCalledTimes(2);
});

it("fails the run on reset errors and closes the connection", async () => {
  mocks.query.mockResolvedValueOnce({ rows: [{ name: `scopesigma_restore_${"c".repeat(32)}`, isTemplate: false }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockRejectedValueOnce(new Error("reset refused"));
  await expect(setup()).rejects.toThrow("reset refused");
  expect(mocks.construct).toHaveBeenCalledTimes(2);
  expect(mocks.end).toHaveBeenCalledTimes(2);
});
