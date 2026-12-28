import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadTestLockKey } from "./load-test-core";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["DATABASE_ADMIN_URL", "TEST_DATABASE_URL"]);

// The driver's guard: without this run's launcher marker on the database it exits 2 before any HTTP request;
// a matching marker is consumed first, so each nonce authorises one run; a held advisory lock (another run) refuses first.
describe.sequential("load-test driver isolation marker", () => {
  const database = `scopesigma_load_marker_${randomBytes(6).toString("hex")}`;
  const project = "scopesigma-dev-marker-test", nonce = randomBytes(16).toString("hex");
  let admin: Client, server: Server, port = 0, requests = 0;
  const url = () => { const target = new URL(process.env.DATABASE_ADMIN_URL!); target.pathname = `/${database}`; return target.toString(); };
  beforeAll(async () => {
    admin = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
    await admin.connect();
    await admin.query(`create database ${database}`);
    server = createServer((_request, response) => { requests += 1; response.end("{}"); });
    for (port = 3440; port < 3500; port += 1) {
      if (await new Promise<boolean>(resolve => { server.once("error", () => resolve(false)); server.listen(port, "127.0.0.1", () => resolve(true)); })) break;
    }
  });
  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    await admin.query(`drop database if exists ${database} with (force)`);
    await admin.end();
  });
  const driver = () => new Promise<{ code: number | null; stderr: string }>(resolve => {
    const child = spawn(process.execPath, ["--import", "tsx", "scripts/dev/load-test.ts", "--", "--base-url", `http://127.0.0.1:${port}`,
      "--project", "01a00000-0000-7000-8000-000000000001", "--iterations", "1"], {
      env: { ...process.env, COMPOSE_PROJECT_NAME: project, LOAD_TEST_DATABASE_URL: url(), LOAD_TEST_NONCE: nonce }, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("close", code => resolve({ code, stderr }));
  });
  const comment = (value: string | null) => admin.query(`comment on database ${database} is ${value === null ? "null" : `'${value}'`}`);

  it.each([
    ["no marker", null],
    ["a foreign project", `scopesigma-load-test:scopesigma-dev-other:${nonce}`],
    ["another run's nonce", `scopesigma-load-test:${project}:${"0".repeat(32)}`],
  ])("refuses a database with %s before any HTTP request", async (_name, marker) => {
    await comment(marker);
    const result = await driver();
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("isolation marker");
    expect(result.stderr).toContain("No write was sent.");
    expect(result.stderr).not.toContain(nonce);
    expect(requests).toBe(0);
  }, 60_000);

  it("refuses while another load test holds this database's advisory lock, leaving the marker unconsumed", async () => {
    const marker = `scopesigma-load-test:${project}:${nonce}`;
    await comment(marker);
    const holder = new Client({ connectionString: url() });
    await holder.connect();
    try {
      await holder.query("select pg_advisory_lock($1::bigint)", [loadTestLockKey]);
      const result = await driver();
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("Another load test holds this database. No write was sent.");
      expect(requests).toBe(0);
      const { rows: [after] } = await admin.query<{ comment: string | null }>(
        "select shobj_description(oid, 'pg_database') as comment from pg_database where datname = $1", [database]);
      expect(after?.comment).toBe(marker);
    } finally { await holder.end(); }
  }, 60_000);

  it("consumes the exact marker before any HTTP request, so a second run with the same nonce refuses", async () => {
    await comment(`scopesigma-load-test:${project}:${nonce}`);
    const result = await driver();
    // Then stops at the empty schema, still before HTTP.
    expect(result.code).toBe(2);
    expect(result.stderr).not.toContain("isolation marker");
    expect(requests).toBe(0);
    const { rows: [after] } = await admin.query<{ comment: string | null }>(
      "select shobj_description(oid, 'pg_database') as comment from pg_database where datname = $1", [database]);
    expect(after?.comment).toBeNull();
    const replay = await driver();
    expect(replay.code).toBe(2);
    expect(replay.stderr).toContain("isolation marker");
    expect(replay.stderr).toContain("No write was sent.");
    expect(requests).toBe(0);
  }, 60_000);
});
