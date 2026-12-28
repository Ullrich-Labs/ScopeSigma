import { mkdir, mkdtemp, writeFile, readdir, stat, open } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { boundedInputRecord } from "./bounded-json";
import { editingCommandSchema } from "./editing-command-schemas";
import { ClientBuckets } from "./client-buckets";
import { AdminFailureLimiter } from "./admin-session";
import { createDownloadAdmission } from "./backup-download-cooldown";
import { cleanupDownloadArchives } from "@/config/download-archives";
import { contentSecurityPolicy } from "@/config/anti-framing";
import { readJsonBody, JSON_BODY_LIMIT, EDITING_BODY_LIMIT } from "./json-body";
import { DOWNLOAD_ARCHIVE_PATTERN } from "@/config/download-archives";
import { buildBackupFilename } from "./backup-filename";
import { retireScopeSubtreeSchema } from "./project-command-schemas";
import { writeDownloadChunk, downloadByteBudget, assertBackupSpace } from "../../scripts/ops/database-recovery";
import { backupDownloadResponse } from "./backup-download-http";
import { editingResponse } from "./editing-http";
import { baselineResponse } from "./baseline-http";
it("bounds client memory and evicts least recently used and expired clients", () => {
  let time = 0, id = 0; const buckets = new ClientBuckets(() => ++id, 100, () => time, 2);
  expect(buckets.get("a")).toBe(1); expect(buckets.get("b")).toBe(2); expect(buckets.get("a")).toBe(1);
  expect(buckets.get("c")).toBe(3); expect(buckets.get("a")).toBe(1); expect(buckets.get("b")).toBe(4);
  time = 100; expect(buckets.get("a")).toBe(5);
});
it("admin per-client failure buckets expire without consuming other clients", () => {
  let time = 0; const buckets = new ClientBuckets(() => new AdminFailureLimiter(() => time, 3), 900_000, () => time);
  for (let i = 0; i < 3; i++) buckets.get("a").fail();
  expect(buckets.get("a").retryAfter()).toBe(900); expect(buckets.get("b").retryAfter()).toBe(0);
  time = 900_000; expect(buckets.get("a").retryAfter()).toBe(0);
});
it("downloads serialize and enforce 60 seconds only after success", () => {
  let time = 0; const guard = createDownloadAdmission(() => time);
  guard.enter(); expect(() => guard.enter()).toThrow(); guard.finish(false); guard.enter(); guard.finish(true);
  expect(() => guard.enter()).toThrow("one minute"); time = 59_001;
  try { guard.enter(); } catch (error) { expect(error).toMatchObject({ httpStatus: 429, details: { retryAfter: 1 } }); }
  time = 60_000; expect(() => guard.enter()).not.toThrow();
});
it("requires twice the real-backup reserve for downloads, leaving real backups unchanged", async () => {
  const root = path.resolve(".tmp/hardening"); await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, "space-"));
  const stats = async () => ({ bavail: 3n * 1024n ** 3n, bsize: 1n });
  await expect(assertBackupSpace(dir, stats)).resolves.toBeUndefined();
  await expect(assertBackupSpace(dir, stats, 2)).rejects.toThrow("Insufficient");
  await expect(assertBackupSpace(dir, async () => ({ bavail: 4n * 1024n ** 3n, bsize: 1n }), 2)).resolves.toBeUndefined();
});
it("startup removes only generated archives and partials, preserving retained backups and other files", async () => {
  const root = path.resolve(".tmp/hardening"); await mkdir(root, { recursive: true }); const dir = await mkdtemp(path.join(root, "stale-"));
  const name = "ScopeSigma-label-2026-11-13-1400-abcdef12.tar.gz";
  for (const file of [name, name + ".partial", "retained.dump", "retained.dump.json", "personal.tar.gz", "ScopeSigma-personal.tar.gz"]) await writeFile(path.join(dir, file), "synthetic");
  cleanupDownloadArchives(dir);
  expect((await readdir(dir)).sort()).toEqual(["ScopeSigma-personal.tar.gz", "personal.tar.gz", "retained.dump", "retained.dump.json"]);
});
it.each(["finish", "cancel", "abort"])("removes streamed archives on %s", async mode => {
  const root = path.resolve(".tmp/hardening"); await mkdir(root, { recursive: true }); const dir = await mkdtemp(path.join(root, "stream-"));
  const archivePath = path.join(dir, "synthetic.tar.gz"); await writeFile(archivePath, Buffer.alloc(1024 * 1024)); await writeFile(archivePath + ".partial", "partial");
  const controller = new AbortController();
  const req = new Request("http://localhost/api/backups/download", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: "{}", signal: controller.signal });
  const response = await backupDownloadResponse(req, async () => ({ archivePath, filename: "synthetic.tar.gz", bytes: 1024 * 1024, createdAt: "synthetic" }));
  expect(response.status).toBe(200);
  if (mode === "finish") await response.arrayBuffer();
  else if (mode === "cancel") await response.body!.cancel();
  else { controller.abort(); await response.arrayBuffer().catch(() => {}); }
  await expect.poll(async () => { try { await stat(archivePath); return true; } catch { return false; } }).toBe(false);
  expect(await readdir(dir)).toEqual([]);
});
it("caps declared and chunked bodies before parsing, preserves a 5000-item retirement", async () => {
  for (const declared of [true, false]) {
    const req = new Request("http://localhost", { method: "POST", headers: declared ? { "content-length": String(JSON_BODY_LIMIT + 1) } : {}, body: " ".repeat(JSON_BODY_LIMIT + 1) });
    await expect(readJsonBody(req)).rejects.toMatchObject({ httpStatus: 413 });
  }
  const ids = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`00000000-0000-7000-8000-${String(i).padStart(12, "0")}`, "00000000-0000-7000-8000-000000000000"]));
  const body = JSON.stringify({ baseRevisionIds: ids, baseEstimateRevisionIds: ids });
  expect(Buffer.byteLength(body)).toBeGreaterThan(JSON_BODY_LIMIT); expect(Buffer.byteLength(body)).toBeLessThan(EDITING_BODY_LIMIT);
  expect(await readJsonBody(new Request("http://localhost", { method: "POST", headers: { "content-length": String(Buffer.byteLength(body)) }, body }), EDITING_BODY_LIMIT)).toHaveProperty("baseRevisionIds");
});
it.each([editingResponse, baselineResponse])("maps size errors to 413 and timeout to retryable 503", async respond => {
  expect((await respond(() => readJsonBody(new Request("http://localhost", { method: "POST", body: "x".repeat(JSON_BODY_LIMIT + 1) })))).status).toBe(413);
  const response = await respond(async () => { throw { code: "57014" }; });
  expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ error: { code: "DATABASE_TIMEOUT", retryable: false } });
});
it("CSP uses fresh nonces, no production eval or inline script permission", () => {
  const csp = contentSecurityPolicy("synthetic");
  for (const directive of ["default-src 'self'", "script-src 'self' 'nonce-synthetic' 'strict-dynamic'", "style-src 'self' 'unsafe-inline'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"]) expect(csp).toContain(directive);
  expect(csp).not.toContain("unsafe-eval"); expect(contentSecurityPolicy("dev", true)).toContain("unsafe-eval");
});

it("rejects oversized or deeply nested inputs and overlong phase notes before service execution", () => {
  expect(boundedInputRecord.safeParse({ notes: "x".repeat(16_001) }).success).toBe(false);
  expect(boundedInputRecord.safeParse(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [String(i), 0]))).success).toBe(false);
  let nested: unknown = 0; for (let i = 0; i < 34; i++) nested = { nested };
  expect(boundedInputRecord.safeParse({ nested }).success).toBe(false);
  expect(boundedInputRecord.safeParse({ quantity: "10000", inputs: ["ordinary", 100] }).success).toBe(true);
  const id = "00000000-0000-7000-8000-000000000001";
  expect(editingCommandSchema.safeParse({ action: "phase.revise", requestId: id, changeSetId: id, phaseId: id, baseRevisionId: id, patch: { notes: "x".repeat(16_001) } }).success).toBe(false);
});

it("first-download budget preserves twice the real reserve and refuses a large first dump", () => {
  const gib = 1024n ** 3n;
  expect(() => downloadByteBudget(5n * gib, 0n, 2n * gib)).toThrow("Insufficient");
  const budget = downloadByteBudget(8n * gib, 0n, gib / 2n);
  expect(budget).toBe((8n * gib - 4n * 1024n * 1024n) / 9n);
  expect(8n * gib - budget).toBeGreaterThanOrEqual(6n * budget + 1024n * 1024n);
});
it.each([undefined, "office"])("cleanup recognizes generated filenames with label %s", label => {
  const name = buildBackupFilename("2026-11-13T12:00:00Z", "00000000-0000-7000-8000-0000abcdef12", { label, timeZone: "UTC" });
  expect(DOWNLOAD_ARCHIVE_PATTERN.test(name)).toBe(true);
  expect(DOWNLOAD_ARCHIVE_PATTERN.test(name + ".partial")).toBe(true);
  expect(DOWNLOAD_ARCHIVE_PATTERN.test(name + ".dump")).toBe(false);
  expect(DOWNLOAD_ARCHIVE_PATTERN.test(name + ".dump.json")).toBe(false);
});
it("accepts retirement maps after a 5000-item import plus one added item", () => {
  const id = "00000000-0000-7000-8000-000000000000";
  const revisions = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`00000000-0000-7000-8000-${String(i).padStart(12, "0")}`, id]));
  const command = { requestId: id, changeSetId: id, rootScopeItemId: id, baseRevisionIds: revisions, baseEstimateRevisionIds: revisions, retiredReason: "SCOPE_REMOVED" };
  expect(editingCommandSchema.safeParse({ action: "scope.retire", ...command }).success).toBe(true);
  expect(retireScopeSubtreeSchema.safeParse({ ...command, projectId: id, actor: { userId: id, assurance: "LOCAL_UNVERIFIED" } }).success).toBe(true);
});
it("emits an exact valid fallback CSP", () => {
  expect(contentSecurityPolicy()).toBe("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
});

it("checks pipe chunks before disk writes so an aborted dump cannot consume its reserve", async () => {
  const root = path.resolve(".tmp/hardening"); await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, "bounded-")); const file = await open(path.join(dir, "partial.dump"), "wx");
  try {
    const budget = downloadByteBudget(4n * 1024n ** 3n + 4n * 1024n * 1024n + 30n, 0n, 1n);
    const written = await writeDownloadChunk(file.fd, Buffer.alloc(8), 0n, budget);
    await expect(writeDownloadChunk(file.fd, Buffer.alloc(3), written, budget)).rejects.toThrow("Insufficient");
    expect((await file.stat()).size).toBe(8);
    expect(4n * 1024n ** 3n + 4n * 1024n * 1024n + 30n - BigInt((await file.stat()).size)).toBeGreaterThanOrEqual(4n * 1024n ** 3n);
  } finally { await file.close(); }
});

it("requires Content-Length for editing bodies over 256 KiB, with chunked small edits allowed", async () => {
  await expect(readJsonBody(new Request("http://localhost", { method: "POST", body: " ".repeat(JSON_BODY_LIMIT + 1) }), EDITING_BODY_LIMIT)).rejects.toMatchObject({ httpStatus: 411 });
  await expect(readJsonBody(new Request("http://localhost", { method: "POST", body: "{}" }), EDITING_BODY_LIMIT)).resolves.toEqual({});
});
it("async disk writes allow timers to fire while applying backpressure", async () => {
  let release!: (bytes: number) => void;
  const pending = writeDownloadChunk(-1, Buffer.alloc(8), 0n, 8n, () => new Promise(resolve => { release = resolve; }));
  let fired = false; await new Promise(resolve => setTimeout(() => { fired = true; resolve(undefined); }, 1));
  expect(fired).toBe(true); release(8); expect(await pending).toBe(8n);
});
