import { afterEach, expect, it, vi } from "vitest";
import { getDatabasePool } from "./client";
import { getPurgePool } from "@/application/admin-purge-service";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
it.each(["application", "purge"])("handles idle %s pool errors with only a generic message", async kind => {
  vi.stubEnv("DATABASE_URL", "postgresql://app:private@synthetic/scopesigma");
  const log = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const environment = { DATABASE_URL: process.env.DATABASE_URL, PURGE_DATABASE_URL: "postgresql://purge:private@synthetic/scopesigma" };
  const pool = kind === "purge" ? getPurgePool(environment) : getDatabasePool();
  const secret = "password-session-hash-connection-details";
  try {
    expect(kind === "purge" ? getPurgePool(environment) : getDatabasePool()).toBe(pool);
    if (kind === "application") expect(pool.options.options).toBe("-c statement_timeout=15000");
    expect(pool.listenerCount("error")).toBe(1);
    const error = Object.assign(new Error(secret), { connectionString: secret, detail: secret });
    expect(() => pool.emit("error", error)).not.toThrow();
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({ action: kind === "purge" ? "database.purge_pool_failed" : "database.pool_failed", level: "error" });
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  } finally { await pool.end(); }
});
