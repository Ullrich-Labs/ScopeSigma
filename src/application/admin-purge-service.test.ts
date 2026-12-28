import { diagnostics } from "./diagnostics";
import { ApplicationError } from "@/application/errors";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { acquirePurgeConnection, callDatabasePurge, getPurgePool, purgeProject, PurgeDatabaseError } from "@/application/admin-purge-service";
import { adminResponse } from "@/application/admin-http";
import { plainError } from "@/shared/plain-language";
import { projectPurgeTables } from "@/shared/project-purge-tables";
import type { PurgeRequest } from "@/contracts/admin";
import { BackupBusyError, type BackupMetadata } from "../../scripts/ops/database-recovery";
import { newUuidV7 } from "@/shared/uuid";
const pool = {} as Pool;
const environment = { DATABASE_URL: "postgresql://app:private@synthetic/scopesigma", PURGE_DATABASE_URL: "postgresql://purge:private@synthetic/scopesigma", BACKUP_DIRECTORY: "/tmp/test", SOURCE_REVISION: "test" };
const input: PurgeRequest = { confirmCode: "TEST", expected: { changeSequence: 2, rowCounts: Object.fromEntries(projectPurgeTables.map(table => [table, 1])) as PurgeRequest["expected"]["rowCounts"] } };
function fixture() {
  const token = randomBytes(32).toString("base64url"), projectId = newUuidV7();
  const backup = { filename: `scopesigma-2026-10-31T12-00-00-000Z-${newUuidV7()}.dump`, bytes: 100, sha256: "a".repeat(64) };
  const client = { release: vi.fn() } as unknown as PoolClient;
  const dependencies = { acquire: vi.fn().mockResolvedValue(client), precheck: vi.fn().mockResolvedValue(undefined), capture: vi.fn().mockResolvedValue({ dumpPath: `/tmp/${backup.filename}` }),
    purgePool: vi.fn().mockReturnValue({} as Pool), verify: vi.fn().mockResolvedValue({ backup } as BackupMetadata), purge: vi.fn().mockResolvedValue(input.expected.rowCounts) };
  const actor = vi.fn().mockResolvedValue({ userId: newUuidV7() });
  const session = vi.fn();
  const execute = (configuration = environment) => purgeProject(pool, projectId, input, session, actor, configuration, dependencies);
  return { token, backup, dependencies, actor, session, execute, client };
}
describe("backup-first purge service", () => {
  it.each([true, false])("returns HTTP 503 for a database project-lock timeout, retryable only after a confirmed rollback (%s), and retains the verified backup", async rollbackConfirmed => {
    const f = fixture();
    f.dependencies.purge.mockRejectedValue(new PurgeDatabaseError("55P03", false, rollbackConfirmed));
    const response = await adminResponse(f.execute);
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "PURGE_PROJECT_BUSY", retryable: rollbackConfirmed, details: { backup: f.backup } } });
    // The admin screen shows plainError(code, message): the purge outcome must survive, not the generic busy text.
    expect(plainError(body.error)).toContain(rollbackConfirmed ? "nothing was deleted" : "rollback could not be confirmed");
    expect(f.dependencies.verify).toHaveBeenCalledOnce();
  });
  it.each([true, false])(
    "returns HTTP 503 for a transient failure before COMMIT, retryable only after a confirmed rollback (%s), and retains the verified backup", async rollbackConfirmed => {
      const f = fixture();
      f.dependencies.purge.mockRejectedValue(new PurgeDatabaseError("40P01", false, rollbackConfirmed));
      const response = await adminResponse(f.execute);
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body).toMatchObject({ error: { code: "PURGE_DATABASE_UNAVAILABLE", retryable: rollbackConfirmed, details: { purgeId: expect.any(String), backup: f.backup } } });
      expect(plainError(body.error)).toContain(rollbackConfirmed ? "nothing was deleted" : "rollback could not be confirmed");
      expect(plainError(body.error)).toContain("backup is retained");
    });
  it("keeps an unknown outcome for a transient failure once COMMIT was sent", async () => {
    const f = fixture();
    f.dependencies.purge.mockRejectedValue(new PurgeDatabaseError("40P01", true, true));
    const response = await adminResponse(f.execute);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "PURGE_OUTCOME_UNKNOWN", retryable: false } });
  });
  it("maps a revoked System admin during the destructive transaction to HTTP 403", async () => {
    const f = fixture();
    f.dependencies.purge.mockRejectedValue(new PurgeDatabaseError("P1009", false, true));
    const response = await adminResponse(f.execute);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "ADMIN_REQUIRED", details: { backup: f.backup } } });
  });
  it.each([["23505", 422], ["P1003", 404]] as const)(
    "maps non-transient %s to non-retryable HTTP %s PURGE_FAILED", async (code, status) => {
      const f = fixture();
      f.dependencies.purge.mockRejectedValue(new PurgeDatabaseError(code, false, true));
      const response = await adminResponse(f.execute);
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error: { code: "PURGE_FAILED", retryable: false, details: { backup: f.backup } } });
    });
  it("never calls the database purge before capture and independent verification succeed", async () => {
    const f = fixture(), order: string[] = [];
    f.dependencies.precheck.mockImplementation(async () => { order.push("precheck"); });
    f.actor.mockImplementation(async () => { order.push("actor"); return { userId: newUuidV7() }; });
    f.dependencies.acquire.mockImplementation(async () => { order.push("acquire"); return f.client; });
    f.dependencies.capture.mockImplementation(async () => { order.push("capture"); return { dumpPath: "/tmp/test.dump" }; });
    f.dependencies.verify.mockImplementation(async () => { order.push("verify"); return { backup: f.backup }; });
    f.dependencies.purge.mockImplementation(async () => { order.push("purge"); return input.expected.rowCounts; });
    expect(await f.execute()).toMatchObject({ backup: f.backup, deletedCounts: input.expected.rowCounts });
    expect(order).toEqual(["precheck", "actor", "acquire", "capture", "verify", "purge"]);
    expect(f.dependencies.capture.mock.calls[0]?.[0]).toMatchObject({ serializeCapture: true });
    expect(f.dependencies.purge.mock.calls[0]?.[1]).toHaveLength(10);
    expect(f.dependencies.purge.mock.calls[0]?.[0]).toBe(f.client);
    expect(f.session).toHaveBeenCalledOnce();
  });
  it("rechecks the session after verified backup; an expired/revoked session names the retained backup and releases the connection", async () => {
    const f = fixture(); f.session.mockImplementation(() => { throw new ApplicationError({ code: "ADMIN_SESSION_EXPIRED", httpStatus: 401, message: "Session expired; enter the password again." }); });
    const response = await adminResponse(f.execute);
    expect(response.status).toBe(401); expect(f.dependencies.verify).toHaveBeenCalledOnce(); expect(f.dependencies.purge).not.toHaveBeenCalled(); expect(f.client.release).toHaveBeenCalledOnce();
    const body = await response.json(); expect(body.error.details.backup).toEqual(f.backup);
    expect(body.error.message).toContain(f.backup.filename); expect(body.error.message).toContain(f.backup.sha256); expect(body.error.message).toContain("Nothing was deleted");
  });
  it.each(["capture", "verify"] as const)("refuses deletion after %s failure", async step => {
    const f = fixture(); f.dependencies[step].mockRejectedValue(new Error(f.token));
    const response = await adminResponse(f.execute);
    expect(response.status).toBe(503); expect(await response.text()).not.toContain(f.token);
    expect(f.dependencies.purge).not.toHaveBeenCalled(); expect(f.actor).toHaveBeenCalledOnce();
    expect(f.client.release).toHaveBeenCalledOnce();
  });
  it("resolves the actor before capture, so an actor failure takes no backup", async () => {
    const f = fixture(); f.actor.mockRejectedValue(new Error("Actor could not be resolved"));
    await expect(f.execute()).rejects.toThrow("Actor could not be resolved");
    expect(f.dependencies.capture).not.toHaveBeenCalled(); expect(f.dependencies.purge).not.toHaveBeenCalled();
  });
  it("reports BackupBusy as 409, and pre-check failure takes no backup", async () => {
    const busy = fixture(); busy.dependencies.capture.mockRejectedValue(new BackupBusyError());
    expect((await adminResponse(busy.execute)).status).toBe(409); expect(busy.dependencies.purge).not.toHaveBeenCalled();
    const stale = fixture(); stale.dependencies.precheck.mockRejectedValue(new Error("state mismatch"));
    await expect(stale.execute()).rejects.toThrow("state mismatch"); expect(stale.dependencies.capture).not.toHaveBeenCalled();
  });
  it("checks revocation again on the acquired connection immediately before SQL, rolling back without invoking the function", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ counts: input.expected.rowCounts }] }), release = vi.fn();
    const connection = { connect: vi.fn().mockResolvedValue({ query, release }) } as unknown as Pool;
    await expect(callDatabasePurge(connection, [], () => { throw new ApplicationError({ code: "ADMIN_SESSION_EXPIRED", httpStatus: 401, message: "Expired" }); })).rejects.toMatchObject({ code: "ADMIN_SESSION_EXPIRED" });
    expect(query).toHaveBeenCalledWith("rollback"); expect(query.mock.calls.some(([sql]) => String(sql).includes("admin_purge_project"))).toBe(false); expect(release).toHaveBeenCalledOnce();
  });
  it.each([false, true])("never emits or returns the token on success/failure (failure=%s); failed purges retain backup reference", async failure => {
    const f = fixture(), output: string[] = [];
    if (failure) f.dependencies.purge.mockRejectedValue({ code: "P1006", detail: f.token, message: f.token });
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation((value: string | Uint8Array) => { output.push(String(value)); return true; });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((value: string | Uint8Array) => { output.push(String(value)); return true; });
    let body = "", status = 0;
    try { const response = await adminResponse(f.execute); status = response.status; body = await response.text(); }
    finally { stdout.mockRestore(); stderr.mockRestore(); }
    expect(status).toBe(failure ? 409 : 200); expect(body).not.toContain(f.token); expect(output.join("\n")).not.toContain(f.token);
    expect(body).toContain(f.backup.filename); if (failure) expect(body).toContain("retained");
  });
});

describe("purge connection preflight", () => {
  it("rejects mismatched configuration in the pool and service before any backup or connection", async () => {
    const f = fixture(), configuration = { ...environment, PURGE_DATABASE_URL: environment.PURGE_DATABASE_URL + "_other" };
    expect(() => getPurgePool(configuration)).toThrow(expect.objectContaining({ code: "PURGE_CONNECTION_MISMATCH" }));
    await expect(f.execute(configuration)).rejects.toMatchObject({ code: "PURGE_CONNECTION_MISMATCH" });
    expect(f.dependencies.acquire).not.toHaveBeenCalled(); expect(f.dependencies.capture).not.toHaveBeenCalled(); expect(f.dependencies.purge).not.toHaveBeenCalled();
  });
  it.each(["28P01", "ping"])("maps %s before capture to 503 without a backup or leaked driver error", async code => {
    const f = fixture(), error = Object.assign(new Error(f.token), { code });
    const query = vi.fn().mockRejectedValue(error), release = vi.fn();
    const application = { query: vi.fn().mockResolvedValue({ rows: [{ name: "scopesigma" }] }) } as unknown as Pool;
    const purge = { connect: code === "ping" ? vi.fn().mockResolvedValue(Object.assign(new EventEmitter(), { query, release })) : vi.fn().mockRejectedValue(error) } as unknown as Pool;
    f.dependencies.acquire.mockImplementation(() => acquirePurgeConnection(application, purge));
    const response = await adminResponse(f.execute), body = await response.json();
    expect(response.status).toBe(503); expect(body.error.code).toBe("PURGE_CONNECTION_UNAVAILABLE");
    expect(body.error.message).toContain("Nothing was deleted"); expect(JSON.stringify(body)).not.toContain(f.token);
    expect(f.dependencies.capture).not.toHaveBeenCalled(); expect(f.dependencies.purge).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(code === "ping" ? 1 : 0);
  });
  it("checks current_database on both connections before capture and retains the acquired connection", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ name: "scopesigma" }] }), release = vi.fn(), client = Object.assign(new EventEmitter(), { query, release });
    const application = { query } as unknown as Pool, purge = { connect: vi.fn().mockResolvedValue(client) } as unknown as Pool;
    expect(await acquirePurgeConnection(application, purge)).toBe(client);
    expect(query).toHaveBeenCalledTimes(2); expect(query).toHaveBeenCalledWith({ text: "select current_database() as name", query_timeout: 5000 }); expect(release).not.toHaveBeenCalled();
    expect(client.listenerCount("error")).toBe(1);
    client.release();
    expect(client.listenerCount("error")).toBe(0);
  });
  it.each(["capture", "verify", "failed-verify"])("handles a held-client error during %s without invoking purge or leaking the error", async step => {
    const f = fixture(), release = vi.fn(), query = vi.fn().mockResolvedValue({ rows: [{ name: "scopesigma" }] });
    const client = Object.assign(new EventEmitter(), { query, release });
    const application = { query } as unknown as Pool, purge = { connect: vi.fn().mockResolvedValue(client) } as unknown as Pool;
    f.dependencies.acquire.mockImplementation(() => acquirePurgeConnection(application, purge));
    const failure = new Error(f.token);
    if (step === "capture") f.dependencies.capture.mockImplementation(async () => {
      expect(() => client.emit("error", failure)).not.toThrow();
      return { dumpPath: `/tmp/${f.backup.filename}` };
    });
    else f.dependencies.verify.mockImplementation(async () => {
      expect(() => client.emit("error", failure)).not.toThrow();
      if (step === "failed-verify") throw new Error("Verification failed");
      return { backup: f.backup };
    });
    const response = await adminResponse(f.execute), body = await response.json();
    expect(response.status).toBe(503); expect(body.error.code).toBe("PURGE_CONNECTION_UNAVAILABLE");
    expect(body.error.message).toContain("Nothing was deleted"); expect(body.error.message).toContain(f.backup.filename);
    expect(JSON.stringify(body)).not.toContain(f.token); expect(f.dependencies.purge).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledExactlyOnceWith(failure); expect(client.listenerCount("error")).toBe(0);
  });
  it("reports a concurrent purge as BACKUP_BUSY while the first waits for the single client", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ name: "scopesigma" }] }), release = vi.fn();
    const client = Object.assign(new EventEmitter(), { query, release });
    let connect!: (client: PoolClient) => void;
    const purge = { connect: vi.fn(() => new Promise<PoolClient>(resolve => { connect = resolve; })) } as unknown as Pool;
    const application = { query } as unknown as Pool;
    const first = acquirePurgeConnection(application, purge);
    const f = fixture(); f.dependencies.acquire.mockImplementation(() => acquirePurgeConnection(application, purge));
    const response = await adminResponse(f.execute), body = await response.json();
    expect(response.status).toBe(409); expect(body.error.code).toBe("BACKUP_BUSY"); expect(body.error.message).toContain("Another purge or backup is running");
    expect(f.dependencies.capture).not.toHaveBeenCalled(); expect(f.dependencies.purge).not.toHaveBeenCalled();
    connect(client as unknown as PoolClient); await first;
    await expect(acquirePurgeConnection(application, purge)).rejects.toMatchObject({ code: "BACKUP_BUSY" });
    client.release();
    // Releasing the first lease makes the pool available again.
    client.release = release;
    const next = acquirePurgeConnection(application, purge); connect(client as unknown as PoolClient); (await next).release();
    expect(release).toHaveBeenCalledTimes(2);
  });
  it("classifies direct pool acquisition failures before transaction SQL as unavailable", async () => {
    const connection = { connect: vi.fn().mockRejectedValue(new Error("Sensitive driver message")) } as unknown as Pool;
    await expect(callDatabasePurge(connection, [])).rejects.toMatchObject({ code: "PURGE_CONNECTION_UNAVAILABLE", httpStatus: 503 });
  });
  it("includes the retained backup if the acquired-connection session recheck fails", async () => {
    const f = fixture(); f.dependencies.purge.mockRejectedValue(new ApplicationError({ code: "ADMIN_SESSION_EXPIRED", httpStatus: 401, message: "Expired" }));
    const response = await adminResponse(f.execute), body = await response.json();
    expect(response.status).toBe(401); expect(body.error.message).toContain(f.backup.filename); expect(body.error.message).toContain(f.backup.sha256);
    expect(body.error.details.backup).toEqual(f.backup);
  });
});

describe("purge transaction outcomes", () => {
  it("preserves the default lock timeout SQL and binds an injected timeout in milliseconds", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ counts: input.expected.rowCounts }] });
    const client = { query, release: vi.fn() } as unknown as PoolClient;

    await callDatabasePurge(client, []);
    expect(query).toHaveBeenNthCalledWith(2, "set local lock_timeout='2s'");

    query.mockClear();
    await callDatabasePurge(client, [], undefined, { lockTimeoutMs: 100 });
    expect(query).toHaveBeenNthCalledWith(2, "select set_config('lock_timeout', $1, true)", ["100ms"]);
  });

  function transaction(failAt: "select" | "commit" | "release", error: unknown, rollbackFails = false) {
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith(failAt)) throw error;
      if (sql === "rollback" && rollbackFails) throw new Error("Broken rollback connection");
      return { rows: [{ counts: input.expected.rowCounts }] };
    });
    const release = vi.fn(() => { if (failAt === "release") throw error; }), client = { query, release };
    const pool = { connect: vi.fn().mockResolvedValue(client) } as unknown as Pool;
    const f = fixture(); f.dependencies.purge.mockImplementation((_, args) => callDatabasePurge(pool, args));
    return { ...f, query, release };
  }
  it.each([
    { code: undefined, rollbackFails: false }, { code: undefined, rollbackFails: true }, { code: "P1006", rollbackFails: false },
  ])("reports a lost COMMIT acknowledgement as unknown even after successful rollback: %j", async ({ code, rollbackFails }) => {
    const error = Object.assign(new Error("Lost commit acknowledgement"), { code });
    const f = transaction("commit", error, rollbackFails);
    const response = await adminResponse(f.execute), body = await response.json();
    expect(response.status).toBe(503);
    expect(body).toMatchObject({ error: { code: "PURGE_OUTCOME_UNKNOWN", details: { purgeId: f.dependencies.purge.mock.calls[0]?.[1][0], backup: f.backup } } });
    expect(body.error.message).toContain("Check the purge log on the Admin page");
    expect(body.error.message).toContain(body.error.details.purgeId);
    expect(body.error.message).toContain(f.backup.filename);
    expect(JSON.stringify(body)).not.toContain("nothing was deleted"); expect(JSON.stringify(body)).not.toContain(f.token);
    expect(f.query).toHaveBeenCalledWith("commit"); expect(f.query).toHaveBeenCalledWith("rollback");
    expect(f.release).toHaveBeenCalledWith(rollbackFails ? expect.any(Error) : undefined);
  });
  it.each([false, true])("keeps the original SQL error classification when rollback fails=%s", async rollbackFails => {
    const f = transaction("select", { code: "P1006", detail: "Sensitive bind data" }, rollbackFails);
    const response = await adminResponse(f.execute), body = await response.json();
    expect(response.status).toBe(409); expect(body.error.code).toBe("PURGE_STATE_CHANGED");
    expect(body.error.message.includes("nothing was deleted")).toBe(!rollbackFails);
    expect(body.error.details.backup).toEqual(f.backup);
    expect(f.query).not.toHaveBeenCalledWith("commit"); expect(f.query).toHaveBeenCalledWith("rollback");
    expect(f.release).toHaveBeenCalledWith(rollbackFails ? expect.any(Error) : undefined);
  });
  it("does not claim confirmed rollback for a non-SQL connection failure", async () => {
    const f = transaction("select", new Error("Connection failed"));
    const response = await adminResponse(f.execute), body = await response.json();
    expect(response.status).toBe(503); expect(body.error.code).toBe("PURGE_OUTCOME_UNKNOWN");
    expect(body.error.message).not.toContain("nothing was deleted");
  });
  it("reports a failure after acknowledged COMMIT as unknown", async () => {
    const f = transaction("release", { code: "P1006" });
    const response = await adminResponse(f.execute), body = await response.json();
    expect(response.status).toBe(503); expect(body.error.code).toBe("PURGE_OUTCOME_UNKNOWN");
    expect(body.error.details).toMatchObject({ purgeId: f.dependencies.purge.mock.calls[0]?.[1][0], backup: f.backup });
    expect(f.query).toHaveBeenCalledWith("commit"); expect(body.error.message).not.toContain("nothing was deleted");
  });
});

it("never purges when the shared backup storage reserve refuses capture", async () => {
  const { BackupSpaceError } = await import("../../scripts/ops/database-recovery");
  const f = fixture(); f.dependencies.capture.mockRejectedValue(new BackupSpaceError());
  const response = await adminResponse(f.execute);
  expect(response.status).toBe(507);
  const body = await response.json();
  expect(body.error.code).toBe("PURGE_BACKUP_STORAGE_FULL");
  expect(body.error.message).toContain("Nothing was deleted");
  expect(plainError(body.error, response.status)).toContain("Not enough free disk space to create the safety backup first.");
  expect(plainError(body.error, response.status)).toContain("Nothing was deleted");
  expect(f.dependencies.purge).not.toHaveBeenCalled(); expect(f.dependencies.verify).not.toHaveBeenCalled();
  expect(f.client.release).toHaveBeenCalledOnce();
});

it("N9 filesystem ENOSPC during pre-purge capture is 507 and cannot enter purge", async () => {
  const f = fixture(); f.dependencies.capture.mockRejectedValue(Object.assign(new Error("private path"), { code: "ENOSPC" }));
  const response = await adminResponse(f.execute);
  expect(response.status).toBe(507);
  expect(await response.json()).toMatchObject({ error: { code: "PURGE_BACKUP_STORAGE_FULL" } });
  expect(f.dependencies.purge).not.toHaveBeenCalled();
});

it("N9 connection loss during pre-purge capture can retry safely before deletion", async () => {
  const f = fixture(); f.dependencies.capture.mockRejectedValue(new Error("Connection terminated unexpectedly"));
  const response = await adminResponse(f.execute);
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: { code: "PURGE_BACKUP_FAILED", retryable: true } });
  expect(f.dependencies.purge).not.toHaveBeenCalled();
});

it("records a successful pre-purge backup lifecycle once", async () => {
  const info = vi.spyOn(diagnostics, "info").mockImplementation(() => {});
  try {
    await adminResponse(fixture().execute);
    expect(info.mock.calls.map(([row]) => row.action)).toEqual(["backup.started", "backup.finished"]);
    expect(info.mock.calls[1]?.[0]).toMatchObject({ outcome: "ok" });
  } finally { info.mockRestore(); }
});

it.each(["verify", "contention"] as const)("diagnostic backup completion includes %s", async kind => {
 const f=fixture();
 const info=vi.spyOn(diagnostics,"info").mockImplementation(()=>{}), warn=vi.spyOn(diagnostics,"warn").mockImplementation(()=>{}), error=vi.spyOn(diagnostics,"error").mockImplementation(()=>{});
 try {
   if(kind==="verify") f.dependencies.verify.mockRejectedValue(Error("private"));
   else f.dependencies.capture.mockRejectedValue(new BackupBusyError());
   await expect(f.execute()).rejects.toThrow();
   expect(info.mock.calls.map(([row])=>row.action)).toEqual(["backup.started"]);
   expect([...warn.mock.calls,...error.mock.calls]).toHaveLength(1);
   expect((kind==="verify"?error:warn).mock.calls[0]?.[0]).toMatchObject({action:"backup.finished",outcome:kind==="verify"?"failed":"rejected"});
   expect(f.dependencies.purge).not.toHaveBeenCalled();
 } finally {vi.restoreAllMocks();}
});
it("purge statement timeout never recommends retry, even after confirmed rollback", async () => {
  const f = fixture(); f.dependencies.purge.mockRejectedValue(new PurgeDatabaseError("57014", false, true));
  const response = await adminResponse(f.execute);
  expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ error: { code: "DATABASE_TIMEOUT", retryable: false, details: { backup: f.backup } } });
});
