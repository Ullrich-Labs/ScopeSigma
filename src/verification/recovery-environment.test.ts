import type { SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ClientConfig } from "pg";
import { describe, expect, it, vi } from "vitest";
import { assertRecoveryEnvironment } from "./recovery-environment";
import { recoveryToolEnvironment } from "../../scripts/ops/child-environment";
import { createBackup, restoreBackup, sha256File } from "../../scripts/ops/database-recovery";
import { recoveryClientConfig, recoveryToolConnectionEnvironment } from "../../scripts/ops/recovery-connection";
import { fingerprint } from "../../scripts/ops/recovery-manifest";
import { LIVE_PROJECT, LIVE_PROJECT_PREFIX } from "./live-compose-project";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn<(command: string, args: string[], options: SpawnOptions) => EventEmitter>(),
  clientConfig: vi.fn<(options: ClientConfig) => void>(),
  query: vi.fn<(sql: string) => void>(),
  schemaPoolBoundary: new Error("Stopped at the schema pool boundary"),
}));
vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawn: mocks.spawn,
}));
vi.mock("pg", async importOriginal => ({
  ...await importOriginal<typeof import("pg")>(),
  Pool: class {
    constructor(options: ClientConfig) { mocks.clientConfig(options); }

    query = vi.fn().mockRejectedValue(mocks.schemaPoolBoundary);
    end = vi.fn().mockResolvedValue(undefined);
  },
  Client: class {
    constructor(options: ClientConfig) { mocks.clientConfig(options); }

    connect = vi.fn().mockResolvedValue(undefined);
    end = vi.fn().mockResolvedValue(undefined);
    on = vi.fn();
    removeListener = vi.fn();
    async query(sql: string) {
      mocks.query(sql);
      if (sql.includes("current_database()")) return { rows: [{ serverVersionNum: 190000 }] };
      if (sql.includes("pg_export_snapshot()")) return { rows: [{ snapshot: "test-snapshot" }] };
      return { rows: [] };
    }
  },
}));
vi.mock("../../scripts/ops/database-support", async importOriginal => {
  const original = await importOriginal<typeof import("../../scripts/ops/database-support")>();
  return {
    ...original,
    async verifyCurrentSchema(connection: Parameters<typeof original.verifyCurrentSchema>[0]) {
      try { await original.verifyCurrentSchema(connection); }
      catch (error) { if (error !== mocks.schemaPoolBoundary) throw error; }
    },
  };
});
vi.mock("../../scripts/ops/recovery-diagnostics-client", async importOriginal => ({
  ...await importOriginal<typeof import("../../scripts/ops/recovery-diagnostics-client")>(),
  assertRecoveryWorkerCurrent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../scripts/ops/recovery-manifest", async importOriginal => ({
  ...await importOriginal<typeof import("../../scripts/ops/recovery-manifest")>(),
  captureRecoveryManifest: vi.fn().mockResolvedValue(undefined),
}));

const stripOnlyOverrides = {
  PGSERVICEFILE: "other-service.conf",
  PGSYSCONFDIR: "other-config",
  PGPASSFILE: "other-passfile",
  PGOPTIONS: "-c search_path=x",
};
const extraPgOverrides = {
  PGCLIENTENCODING: "LATIN1", PGSSLROOTCERT: "/nonexistent", PGSSLMODE: "verify-full",
  PGREQUIRESSL: "1", PGSSLNEGOTIATION: "direct", PGGSSENCMODE: "require",
  PGTARGETSESSIONATTRS: "read-write", PGREQUIREAUTH: "scram-sha-256", PGCHANNELBINDING: "require",
  PGAPPNAME: "inherited", PGPASSWORD: "inherited", PGUSER: "inherited", PGCONNECT_TIMEOUT: "1",
  PGREPLICATION: "database", PGBINARY: "1", PG_FUTURE_SETTING: "inherited",
  pgoptions: "-c search_path=y",
};
const libpqOverrides = {
  PGHOST: "other", PGHOSTADDR: "127.0.0.1", PGPORT: "9999", PGSERVICE: "other", PGDATABASE: "other",
  ...stripOnlyOverrides,
};

const recoveryEnvironment = {
  SCOPESIGMA_COMPOSE_PROJECT: "scopesigma-dev-test",
  RECOVERY_SOURCE_ADMIN_URL: "postgresql://admin:secret@recovery-source-postgres:5432/postgres",
  RECOVERY_TARGET_ADMIN_URL: "postgresql://admin:secret@recovery-test-postgres:5432/postgres",
  RECOVERY_APPLICATION_URL: "postgresql://app:secret@recovery-test-postgres:5432/postgres",
};

async function writeRestoreFixture(directory: string) {
  const dumpPath = join(directory, "test.dump");
  const manifest = {
    excludedTableData: [], schemaSha256: "0".repeat(64), tables: [], sequences: [],
    migrations: [], baselines: [], reports: [],
  };
  await writeFile(dumpPath, "x");
  await writeFile(`${dumpPath}.json`, JSON.stringify({
    formatVersion: 1, status: "COMPLETE", createdAt: "2026-01-01T00:00:00.000Z",
    application: { version: "0.0.0", sourceRevision: "TEST", sourceDirty: "false" },
    source: { databaseName: "source_backup", serverVersion: "19.0", serverVersionNum: 190000,
      database: { encoding: "UTF8", localeProvider: "c", collation: "C", ctype: "C", locale: null, icuRules: null } },
    tools: { pgDump: "pg_dump (PostgreSQL) 19.0", pgRestore: "pg_restore (PostgreSQL) 19.0" },
    backup: { filename: "test.dump", bytes: 1, sha256: await sha256File(dumpPath) },
    manifest, manifestSha256: fingerprint(manifest),
  }));
  return dumpPath;
}

describe("Recovery verification isolation", () => {
  it("accepts only the isolated project and its two service endpoints", () => {
    expect(() => assertRecoveryEnvironment(recoveryEnvironment)).not.toThrow();
    expect(() => assertRecoveryEnvironment({ ...recoveryEnvironment,
      RECOVERY_SOURCE_ADMIN_URL: "postgres://admin:secret@recovery-source-postgres:5432/postgres" })).not.toThrow();
  });

  it.each(["PGHOST", "PGHOSTADDR", "PGPORT", "PGSERVICE", "PGDATABASE"])("refuses inherited %s", name => {
    expect(() => assertRecoveryEnvironment({ ...recoveryEnvironment, [name]: "" })).toThrow(name);
  });

  it("removes all inherited PG-prefixed names from recovery tool environments", () => {
    const clean = { NODE_ENV: "test" as const, PATH: "/usr/bin" };
    const parent = { ...libpqOverrides, ...extraPgOverrides, ...clean };
    expect(recoveryToolEnvironment(parent)).toEqual(clean);
    expect(parent).toEqual({ ...libpqOverrides, ...extraPgOverrides, ...clean });
  });

  it("documents the PG prefix rule and matches the independent container proof lists", () => {
    const runbook = readFileSync("docs/operations/RECOVERY_RUNBOOK.md", "utf8");
    const toolSection = runbook.split("### PostgreSQL tool environment\n")[1]?.split("#### Container proof overrides")[0];
    expect(toolSection?.replace(/\s+/g, " ")).toContain("`pg_dump` and `pg_restore` inherit no variables whose names start with `PG` (case-insensitive).");
    const documentedOverrides = runbook.match(/overrides (`PGHOST`[^.]+)\./)?.[1] ?? "";
    // Every list item must be one backticked name; a malformed item fails instead of being skipped.
    const items = documentedOverrides.replace(/\s+/g, " ").split(/, (?:or )?| or /);
    for (const item of items) expect(item).toMatch(/^`PG[A-Z]+`$/);
    const names = items.map(item => item.slice(1, -1)).sort();
    expect(Object.keys(libpqOverrides).sort()).toEqual(names);
    // These proofs validate the postgres container and use its local socket.
    for (const file of ["scripts/dev/load-test.py", "scripts/dev/resilience-drill.py"]) {
      const tuple = readFileSync(file, "utf8").match(/^PG_REDIRECT = \(([^)]*)\)$/m)?.[1] ?? "";
      // Strict items: a missing comma would concatenate two names into one string.
      const entries = tuple.split(",").map(entry => entry.trim());
      for (const entry of entries) expect(entry, file).toMatch(/^"PG[A-Z]+"$/);
      expect(entries.map(entry => entry.slice(1, -1)).sort(), file).toEqual(names);
    }
  });

  it("allows the strip-only overrides in gate preflight and removes them before invoking the tools", () => {
    const clean = { ...recoveryEnvironment, NODE_ENV: "test" as const };
    const parent = { ...clean, ...stripOnlyOverrides };
    expect(() => assertRecoveryEnvironment(parent)).not.toThrow();
    expect(recoveryToolEnvironment(parent)).toEqual(clean);
  });

  it.each([
    ["ssl=on", 'Unsupported recovery URL parameter "ssl"; use sslmode.'],
    ["channel_binding=require", 'Unsupported recovery URL parameter "channel_binding".'],
    ["password=synthetic-query-secret", 'Unsupported recovery URL parameter "password".'],
    ["port=synthetic-query-secret", 'Unsupported recovery URL parameter "port".'],
    ["sslrootcert=first.pem&%73slrootcert=second.pem", 'Repeated recovery URL parameter "sslrootcert".'],
  ])("refuses recovery URL query %s at both boundaries", (query, message) => {
    const connection = `postgresql://test-role:synthetic-authority-secret@recovery-source-postgres:5432/postgres?${query}`;
    expect(() => recoveryToolConnectionEnvironment(connection)).toThrow(new Error(message));
    expect(() => recoveryClientConfig(connection)).toThrow(new Error(message));
  });

  it("names unreadable certificate keys without disclosing their paths", () => {
    for (const key of ["sslrootcert", "sslcert", "sslkey"]) {
      const connection = recoveryEnvironment.RECOVERY_SOURCE_ADMIN_URL + `?sslmode=require&${key}=%2Fmissing%2Fsecret-marker`;
      expect(() => recoveryClientConfig(connection)).toThrow(new Error(`Cannot read recovery URL certificate file for "${key}".`));
      expect(() => recoveryClientConfig(connection)).not.toThrow(/secret-marker/);
    }
  });

  it("preserves certificate-only TLS and an explicit TLS disable", async () => {
    const directory = await mkdtemp(join(tmpdir(), "recovery-certificate-"));
    try {
      const rootCert = join(directory, "root ca.pem");
      await writeFile(rootCert, "test CA");
      const connection = recoveryEnvironment.RECOVERY_SOURCE_ADMIN_URL + `?${new URLSearchParams({ sslrootcert: rootCert })}`;
      expect(recoveryClientConfig(connection).ssl).toEqual({ ca: "test CA" });
      expect(recoveryClientConfig(connection + "&sslmode=disable").ssl).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  const sourceUrl = recoveryEnvironment.RECOVERY_SOURCE_ADMIN_URL;
  it.each([
    ["sslrootcert", ""],
    ["sslrootcert", " \n\t"],
    ["sslcert", ""],
    ["sslkey", ""],
  ])("refuses empty certificate material for %s (%j)", async (parameter, material) => {
    const directory = await mkdtemp(join(tmpdir(), "recovery-empty-certificate-"));
    try {
      const path = join(directory, "private-path.pem");
      await writeFile(path, material);
      const connection = sourceUrl + `?${new URLSearchParams({ sslmode: "require", [parameter]: path })}`;
      const error = new Error(`Recovery URL certificate file for "${parameter}" is empty.`);
      expect.soft(() => recoveryClientConfig(connection)).toThrow(error);
      expect(() => recoveryToolConnectionEnvironment(connection)).toThrow(error);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["verify-ca", "verify-full"])("enforces %s with NODE_TLS_REJECT_UNAUTHORIZED=0", async sslmode => {
    const directory = await mkdtemp(join(tmpdir(), "recovery-verify-certificate-"));
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    try {
      const sslrootcert = join(directory, "root.pem");
      await writeFile(sslrootcert, "test CA");
      const connection = sourceUrl + `?${new URLSearchParams({ sslmode, sslrootcert })}`;
      expect(recoveryClientConfig(connection).ssl).toMatchObject({
        ca: "test CA", rejectUnauthorized: true,
      });
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["applicationConnectionString", "purgeConnectionString"] as const)(
    "refuses an invalid restore %s before spawning pg_restore or creating the database", async parameter => {
      const directory = await mkdtemp(join(tmpdir(), "recovery-invalid-restore-url-"));
      mocks.spawn.mockReset().mockImplementation(command => {
        const child = Object.assign(new EventEmitter(), {
          stdout: Readable.from([Buffer.from(`${command} (PostgreSQL) 19.0\n`)]),
        });
        queueMicrotask(() => child.emit("close", 0));
        return child;
      });
      mocks.query.mockClear();
      try {
        const targetUrl = parameter === "purgeConnectionString"
          ? recoveryEnvironment.RECOVERY_APPLICATION_URL.replace("app:", "purge:")
          : recoveryEnvironment.RECOVERY_APPLICATION_URL;
        await expect.soft(restoreBackup({
          dumpPath: await writeRestoreFixture(directory),
          targetDatabase: "scopesigma_restore_test",
          adminConnectionString: recoveryEnvironment.RECOVERY_TARGET_ADMIN_URL,
          applicationConnectionString: recoveryEnvironment.RECOVERY_APPLICATION_URL,
          [parameter]: targetUrl + "?sslmode=VERIFY-FULL",
        })).rejects.toThrow(new Error('Unsupported recovery URL value for "sslmode".'));
        expect.soft(mocks.spawn.mock.calls.filter(([command]) => command === "pg_restore")).toEqual([]);
        expect(mocks.query.mock.calls.filter(([sql]) => /^create database\b/i.test(sql))).toEqual([]);
      } finally {
        mocks.spawn.mockReset();
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ...["VERIFY-FULL", "verify-full%20", "no-verify", "", "disable "].map(value => [
      `unsupported sslmode ${JSON.stringify(value)}`, sourceUrl + `?sslmode=${value}`,
      'Unsupported recovery URL value for "sslmode".',
    ]),
    ...["disable", "allow", "prefer", "require", "verify-ca", "verify-full", undefined].map(mode => [
      `sslrootcert=system with sslmode ${mode ?? "omitted"}`,
      sourceUrl + `?sslrootcert=system${mode === undefined ? "" : `&sslmode=${mode}`}`,
      'Recovery URL does not support sslrootcert=system; specify a CA file path.',
    ]),
    ["duplicate sslmode", sourceUrl + "?sslmode=disable&sslmode=verify-full", 'Repeated recovery URL parameter "sslmode".'],
    ["mixed-case duplicate sslmode", sourceUrl + "?sslmode=disable&SSLMODE=verify-full", 'Unsupported recovery URL parameter "SSLMODE".'],
    ["port 65536", sourceUrl.replace(":5432", ":65536"), "Recovery requires a valid PostgreSQL URL."],
    ["verify-ca without sslrootcert", sourceUrl + "?sslmode=verify-ca", "Recovery URL requires sslrootcert with sslmode=verify-ca or verify-full."],
    ["verify-full without sslrootcert", sourceUrl + "?sslmode=verify-full", "Recovery URL requires sslrootcert with sslmode=verify-ca or verify-full."],
    ["verify-full with empty sslrootcert", sourceUrl + "?sslmode=verify-full&sslrootcert=", "Recovery URL requires sslrootcert with sslmode=verify-ca or verify-full."],
  ])("refuses %s before backup spawns or constructs a client", async (_case, connectionString, message) => {
    const error = new Error(message);
    expect.soft(() => recoveryToolConnectionEnvironment(connectionString)).toThrow(error);
    expect.soft(() => recoveryClientConfig(connectionString)).toThrow(error);
    mocks.spawn.mockReset().mockImplementation(() => { throw new Error("Unexpected backup tool spawn"); });
    mocks.clientConfig.mockClear();
    const directory = await mkdtemp(join(tmpdir(), "recovery-invalid-url-"));
    try {
      await expect.soft(createBackup({
        connectionString,
        directory, sourceRevision: "TEST", sourceDirty: "false",
      })).rejects.toThrow(error);
      expect(mocks.spawn).not.toHaveBeenCalled();
      expect(mocks.clientConfig).not.toHaveBeenCalled();
    } finally {
      mocks.spawn.mockReset();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses port zero even with an inherited PGPORT", () => {
    vi.stubEnv("PGPORT", "6543");
    try {
      const connection = recoveryEnvironment.RECOVERY_SOURCE_ADMIN_URL.replace(":5432", ":0");
      const error = new Error("Recovery URL port must be between 1 and 65535.");
      expect(() => recoveryClientConfig(connection)).toThrow(error);
      expect(() => recoveryToolConnectionEnvironment(connection)).toThrow(error);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([false, true])("uses URL-only recovery settings with URL TLS and options enabled: %s", async (explicitSettings) => {
    const directory = await mkdtemp(join(tmpdir(), "recovery-tool-environment-"));
    try {
      mocks.spawn.mockClear();
      mocks.clientConfig.mockClear();
      const inherited = { ...libpqOverrides, ...extraPgOverrides };
      for (const [name, value] of Object.entries(inherited)) vi.stubEnv(name, value);
      const rootCert = join(directory, "root ca.pem");
      await writeFile(rootCert, "test CA");
      const options = "-c statement_timeout=5000";
      const sslQuery = explicitSettings ? `?${new URLSearchParams({ sslmode: "verify-full", sslrootcert: rootCert, options })}` : "";
      mocks.spawn.mockImplementation((command, args) => {
        const version = args.includes("--version");
        const child = Object.assign(new EventEmitter(), {
          stdout: version ? Readable.from([Buffer.from(`${command} (PostgreSQL) 19.0\n`)]) : null,
        });
        // Stop each operation at its connected tool invocation.
        queueMicrotask(() => child.emit("close", version || args.includes("--list") ? 0 : 42));
        return child;
      });
      await expect(createBackup({
        connectionString: `postgresql://admin:secret@recovery-source-postgres:6543/source%5Fbackup${sslQuery}`,
        directory, sourceRevision: "TEST", sourceDirty: "false",
        statfs: async () => ({ bavail: 4n * 1024n ** 3n, bsize: 1 }),
      })).rejects.toThrow("pg_dump failed (exit 42)");

      const dumpPath = await writeRestoreFixture(directory);
      const targetDatabase = "scopesigma_restore_test";
      const targetAdminUrl = new URL(recoveryEnvironment.RECOVERY_TARGET_ADMIN_URL + sslQuery);
      const targetPurgeUrl = new URL(targetAdminUrl);
      targetPurgeUrl.username = "purge";
      await expect(restoreBackup({
        dumpPath, targetDatabase,
        adminConnectionString: targetAdminUrl.toString(),
        applicationConnectionString: recoveryEnvironment.RECOVERY_APPLICATION_URL,
        purgeConnectionString: targetPurgeUrl.toString(),
      })).rejects.toThrow("pg_restore failed (exit 42)");

      const urlToolSettings = explicitSettings ? { PGSSLMODE: "verify-full", PGSSLROOTCERT: rootCert, PGOPTIONS: options } : {};
      const backupToolSettings = { PGHOST: "recovery-source-postgres", PGPORT: "6543", PGDATABASE: "source_backup",
        PGUSER: "admin", PGPASSWORD: "secret", ...urlToolSettings };
      const targetToolSettings = { PGHOST: targetAdminUrl.hostname, PGPORT: targetAdminUrl.port, PGDATABASE: targetDatabase,
        PGUSER: "admin", PGPASSWORD: "secret", ...urlToolSettings };
      const clients = mocks.clientConfig.mock.calls.map(([config]) => config);
      const { Client: RealClient } = await vi.importActual<typeof import("pg")>("pg");
      expect(clients).toHaveLength(5);
      for (const config of clients) {
        expect(config).toEqual(expect.objectContaining({
          user: "admin", password: "secret", client_encoding: "UTF8",
          ssl: explicitSettings ? { ca: "test CA", rejectUnauthorized: true } : false,
        }));
        const client = new RealClient(config);
        expect(client).toMatchObject({
          ssl: explicitSettings ? { ca: "test CA", rejectUnauthorized: true } : false,
          binary: false,
          replication: "false",
          connectionParameters: {
            options: explicitSettings ? options : " ", client_encoding: "UTF8",
            sslnegotiation: "postgres", connect_timeout: 10,
          },
        });
      }
      expect(mocks.spawn.mock.calls.map(([command, args, { env }]) => ({
        command,
        version: args.includes("--version"),
        // An omitted env means the child inherits process.env, so inspect what it would really receive.
        settings: Object.fromEntries(Object.entries(env ?? process.env).filter(([name]) => /^pg/i.test(name))),
      }))).toEqual([
        { command: "pg_dump", version: true, settings: {} },
        { command: "pg_restore", version: true, settings: {} },
        { command: "pg_dump", version: false, settings: { PGCONNECT_TIMEOUT: "10", ...backupToolSettings } },
        { command: "pg_dump", version: true, settings: {} },
        { command: "pg_restore", version: true, settings: {} },
        { command: "pg_restore", version: false, settings: {} },
        { command: "pg_restore", version: false, settings: { PGCONNECT_TIMEOUT: "10", ...targetToolSettings } },
      ]);
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([undefined, "", "scopesigma-dev-", "scopesigma-local", LIVE_PROJECT, `${LIVE_PROJECT_PREFIX}-test`, " scopesigma-dev-task", "scopesigma-dev-task\n"])("refuses project marker %j", marker => {
    expect(() => assertRecoveryEnvironment({ ...recoveryEnvironment, SCOPESIGMA_COMPOSE_PROJECT: marker })).toThrow("SCOPESIGMA_COMPOSE_PROJECT");
  });

  for (const name of ["RECOVERY_SOURCE_ADMIN_URL", "RECOVERY_TARGET_ADMIN_URL", "RECOVERY_APPLICATION_URL"] as const) {
    it(`${name} is required and cannot redirect to live or another connection`, () => {
      const original = recoveryEnvironment[name];
      const url = new URL(original);
      for (const value of [undefined, "", "malformed-secret", original.replace("postgresql:", "https:"),
        ...["localhost", "127.0.0.1", `${LIVE_PROJECT}-postgres-1`, "scopesigma.example.internal", "recovery-postgres", `${url.hostname}.evil`, "postgres", url.hostname === "recovery-source-postgres" ? "recovery-test-postgres" : "recovery-source-postgres"].map(host => original.replace(url.hostname, host)),
        original.replace(":5432", ":3000"), original.replace(":5432", ""), original.replace("/postgres", "/scopesigma"),
        original.replace("admin:secret@", ""), original.replace(":secret@", "@"),
        `${original}?host=live`, `${original}?hostaddr=127.0.0.1`, `${original}?dbname=scopesigma`, `${original}#host=live`,
      ]) {
        // The application URL has a different username; check missing credentials explicitly below.
        if (value === original) continue;
        expect(() => assertRecoveryEnvironment({ ...recoveryEnvironment, [name]: value })).toThrow(name);
      }
      const noCredentials = new URL(original); noCredentials.username = ""; noCredentials.password = "";
      expect(() => assertRecoveryEnvironment({ ...recoveryEnvironment, [name]: noCredentials.href })).toThrow(name);
    });
  }

  it("does not disclose credentials in refusal errors", () => {
    const bad = "postgresql://admin:private-password@live/postgres";
    try { assertRecoveryEnvironment({ ...recoveryEnvironment, RECOVERY_TARGET_ADMIN_URL: bad }); }
    catch (error) { expect(String(error)).not.toContain("private-password"); return; }
    throw new Error("Expected refusal");
  });
});
