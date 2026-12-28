import { execFileSync } from "node:child_process";
import { constants } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as browserIsolation from "./browser-isolation";
import { e2eGateEnvironment } from "./gate-environment";
import { purgeRoleConnection } from "../../scripts/ops/application-role";
import { describe, expect, it, vi } from "vitest";
import { browserGroupDatabaseUrl, isolatedBrowserGroups } from "./browser-isolation";

const pg = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn(), end: vi.fn() }));
vi.mock("pg", () => ({ Client: class { connect = pg.connect; query = pg.query; end = pg.end; }, Pool: class {} }));
import { recreateVerificationDatabase } from "../../scripts/ops/database-support";

const admin = "postgresql://owner:secret@postgres:5432/postgres";
const template = "postgresql://owner:secret@postgres:5432/scopesigma_m4a_e2e";
describe("browser clone isolation (#275)", () => {
  it("lowers browser CPU priority and passes it to server and worker children", () => {
    const isolationModule = pathToFileURL(resolve("src/verification/browser-isolation.ts")).href;
    const result = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { lowerBrowserPriority } from ${JSON.stringify(isolationModule)};
      import { getPriority } from "node:os";
      import { execFileSync } from "node:child_process";
      lowerBrowserPriority();
      const child = Number(execFileSync(process.execPath, ["-e", "process.stdout.write(String(require('node:os').getPriority()))"], { encoding: "utf8" }));
      process.stdout.write(JSON.stringify({ browser: getPriority(), child }));
    `], { encoding: "utf8" });
    const priority = JSON.parse(result) as { browser: number; child: number };
    expect(priority.browser).toBeGreaterThanOrEqual(constants.priority.PRIORITY_BELOW_NORMAL);
    expect(priority.child).toBe(priority.browser);
  });
  it("starts a fresh server per test only on port 3110", () => {
    const freshServerGroups = isolatedBrowserGroups.filter(group => group.freshServerPerTest);
    expect(freshServerGroups.map(group => group.port)).toEqual([3110]);
  });
  it("assigns distinct verification databases and nonreserved ports", () => {
    const urls = isolatedBrowserGroups.map(group => browserGroupDatabaseUrl(template, group.name));
    expect(new Set(urls).size).toBe(isolatedBrowserGroups.length);
    expect(new Set(isolatedBrowserGroups.map(group => group.port)).size).toBe(isolatedBrowserGroups.length);
    for (const group of isolatedBrowserGroups) expect([3000, 3100, 3101, 3102]).not.toContain(group.port);
    const app = browserGroupDatabaseUrl(template.replace("owner:secret", "app:password"), "backup");
    expect(new URL(app).username).toBe("app");
    expect(new URL(app).pathname).toBe("/scopesigma_m4a_e2e_backup");
  });
  it.each(["scopesigma", "production", "scopesigma_live", `scopesigma_${"a".repeat(50)}_e2e`])("rejects unsafe clone source %s", name => {
    expect(() => browserGroupDatabaseUrl(template.replace("scopesigma_m4a_e2e", name), "backup")).toThrow();
  });
  it("uses the same 63-byte clone boundary for URLs and database creation", async () => {
    const suffix = "_configured_calculators";
    const source = `scopesigma_${"a".repeat(63 - suffix.length - "scopesigma__e2e".length)}_e2e`;
    const connection = template.replace("scopesigma_m4a_e2e", source);
    const clone = browserGroupDatabaseUrl(connection, "configured-calculators");
    expect(decodeURIComponent(new URL(clone).pathname.slice(1))).toHaveLength(63);
    await expect(recreateVerificationDatabase({ adminConnectionString: admin, targetConnectionString: clone, templateConnectionString: connection })).resolves.toBe(`${source}${suffix}`);
    vi.clearAllMocks();
    const longer = source.replace("_e2e", "a_e2e");
    const longerConnection = connection.replace(source, longer);
    expect(() => browserGroupDatabaseUrl(longerConnection, "configured-calculators")).toThrow();
    await expect(recreateVerificationDatabase({ adminConnectionString: admin, targetConnectionString: `${longerConnection}${suffix}`, templateConnectionString: longerConnection })).rejects.toThrow();
    expect(pg.connect).not.toHaveBeenCalled();
  });
  it("leaves role naming exclusively to the gate environment", () => {
    expect(browserIsolation).not.toHaveProperty("browserRoleDatabaseUrl");
  });
  it("preserves the gate's per-run application and purge logins on every clone", () => {
    const nonce = "a".repeat(32);
    const environment = e2eGateEnvironment({ NODE_ENV: "test", E2E_APP_DATABASE_URL: template,
      E2E_FRESH_APP_DATABASE_URL: template.replace("m4a", "fresh"), PURGE_DB_USER: "unit_purge", PURGE_DB_PASSWORD: "purge-private" }, nonce);
    for (const group of isolatedBrowserGroups) {
      for (const variable of ["E2E_APP_DATABASE_URL", "E2E_FRESH_APP_DATABASE_URL"] as const) {
        const source = new URL(environment[variable]!);
        const clone = new URL(browserGroupDatabaseUrl(source.toString(), group.name));
        expect(clone.username).toBe(`gate_e2e_app_${nonce}`);
        expect(clone.password).toBe(source.password);
        expect(clone.host).toBe(source.host);
      }
      const purge = new URL(purgeRoleConnection(browserGroupDatabaseUrl(template, group.name), environment));
      expect(purge.username).toBe(`gate_e2e_purge_${nonce}`);
      expect(purge.password).toBe("purge-private");
    }
  });
  it("rejects unknown groups", () => expect(() => browserGroupDatabaseUrl(template, "other")).toThrow());
  it.each([
    { source: template.replace("scopesigma_m4a_e2e", "scopesigma"), target: template + "_backup" },
    { source: template, target: template },
    { source: template, target: template.replace("postgres:5432", "live:5432") + "_backup" },
    { source: template, target: template + "_backup?host=live" },
    { source: template + "?host=live", target: template + "_backup" },
    { source: template, target: template.replace("scopesigma_m4a_e2e", "scopesigma_other") },
  ])("refuses unsafe template/target before connecting: $target", async ({ source, target }) => {
    vi.clearAllMocks();
    await expect(recreateVerificationDatabase({ adminConnectionString: admin, targetConnectionString: target, templateConnectionString: source })).rejects.toThrow();
    expect(pg.connect).not.toHaveBeenCalled();
  });
  it("clones via TEMPLATE after dropping only the derived verification target", async () => {
    vi.clearAllMocks();
    await recreateVerificationDatabase({ adminConnectionString: admin, targetConnectionString: template + "_backup", templateConnectionString: template });
    expect(pg.query.mock.calls.map(([sql]) => sql)).toEqual([
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
      'drop database if exists "scopesigma_m4a_e2e_backup"',
      'create database "scopesigma_m4a_e2e_backup" template "scopesigma_m4a_e2e"',
    ]);
    expect(pg.query.mock.calls[0]?.[1]).toEqual(["scopesigma_m4a_e2e_backup"]);
    expect(pg.end).toHaveBeenCalledOnce();
  });
});
