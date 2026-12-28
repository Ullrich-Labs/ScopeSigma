import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBackupDownload } from "@/application/backup-download-service";
import { ApplicationError } from "@/application/errors";
import { BackupOperationalError } from "../../scripts/ops/database-recovery";
import { backupDownloadResponse, validateBackupDownloadRequest } from "@/application/backup-download-http";

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open) };
});

function request(headers: Record<string, string> = {}, body = "{}") {
  return new Request("http://127.0.0.1:3000/api/backups/download", {
    method: "POST", headers: { host: "127.0.0.1:3000", "content-type": "application/json", ...headers }, body,
  });
}
afterEach(() => vi.unstubAllEnvs());

describe("Browser backup download HTTP boundary", () => {
  it("accepts a direct same-origin browser request including the container bind hostname", async () => {
    await expect(validateBackupDownloadRequest(request({ origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin" }))).resolves.toBeUndefined();
    await expect(validateBackupDownloadRequest(new Request("http://0.0.0.0:3000/api/backups/download", {
      method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json" }, body: "{}",
    }))).resolves.toBeUndefined();
  });

  it("rejects foreign, sibling, opaque and malformed browser origins before capture", async () => {
    const prepare = vi.fn();
    const foreignHeaders: Array<Record<string, string>> = [{ origin: "https://foreign.example" }, { origin: "http://127.0.0.1:3001" }, { origin: "null" },
      { origin: "not a URL" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }];
    for (const headers of foreignHeaders) {
      const response = await backupDownloadResponse(request(headers), prepare);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "BACKUP_ORIGIN_REJECTED", retryable: false } });
    }
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rejects a matching foreign Origin and Host while allowing explicit loopback hosts with ports", async () => {
    const prepare = vi.fn();
    for (const host of ["attacker.example:3000", "127.0.0.1.attacker.example:3000", "user@127.0.0.1:3000", "localhost:65536", "localhost:0", "localhost:3000/path"]) {
      const response = await backupDownloadResponse(request({ host, origin: `http://${host}` }), prepare);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "BACKUP_HOST_REJECTED" } });
    }
    expect(prepare).not.toHaveBeenCalled();
    for (const host of ["127.0.0.1:3000", "localhost:3001", "[::1]:3000"]) {
      await expect(validateBackupDownloadRequest(request({ host, origin: `http://${host}` }))).resolves.toBeUndefined();
    }
  });

  it("accepts an explicitly allowlisted private hostname and keeps every other guard", async () => {
    vi.stubEnv("SCOPESIGMA_ALLOWED_HOSTS", "localhost,127.0.0.1,[::1],app,scopesigma.example.internal");
    const lan = (headers: Record<string, string>, url = "https://0.0.0.0:3000/api/backups/download") => new Request(url, {
      method: "POST", headers: { host: "scopesigma.example.internal", "content-type": "application/json", ...headers }, body: "{}" });
    await expect(validateBackupDownloadRequest(lan({ origin: "https://scopesigma.example.internal", "sec-fetch-site": "same-origin" }))).resolves.toBeUndefined();
    const prepare = vi.fn();
    const rejected: Array<[Request, string]> = [
      [lan({ host: "other.example.internal", origin: "https://other.example.internal" }), "BACKUP_HOST_REJECTED"],
      [lan({ host: "scopesigma.example.internal.attacker.example", origin: "https://scopesigma.example.internal.attacker.example" }), "BACKUP_HOST_REJECTED"],
      [lan({ host: "attacker.example", "x-forwarded-host": "scopesigma.example.internal", forwarded: "host=scopesigma.example.internal" }), "BACKUP_HOST_REJECTED"],
      [lan({ origin: "https://foreign.example" }), "BACKUP_ORIGIN_REJECTED"],
      [lan({ origin: "http://scopesigma.example.internal" }), "BACKUP_ORIGIN_REJECTED"],
      [lan({ "sec-fetch-site": "cross-site" }), "BACKUP_ORIGIN_REJECTED"],
    ];
    for (const [input, code] of rejected) {
      const response = await backupDownloadResponse(input, prepare);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code } });
    }
    expect(prepare).not.toHaveBeenCalled();
  });

  it("fails closed on a missing Host or invalid allowlist configuration", async () => {
    const prepare = vi.fn();
    const missing = new Request("http://127.0.0.1:3000/api/backups/download", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect((await backupDownloadResponse(missing, prepare)).status).toBe(403);
    vi.stubEnv("SCOPESIGMA_ALLOWED_HOSTS", "*");
    const response = await backupDownloadResponse(request(), prepare);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "BACKUP_HOST_REJECTED" } });
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rejects simple form requests and caller-supplied paths, options, arrays or invalid JSON", async () => {
    const prepare = vi.fn();
    expect((await backupDownloadResponse(request({ "content-type": "text/plain" }), prepare)).status).toBe(415);
    for (const body of ['{"path":"/backups/old.dump"}', '{"source":"other"}', "[]", "null", "false", "", "{bad}"]) {
      expect((await backupDownloadResponse(request({}, body), prepare)).status).toBe(400);
    }
    expect(prepare).not.toHaveBeenCalled();
  });

  it("bounds both declared and streamed body size", async () => {
    const prepare = vi.fn();
    expect((await backupDownloadResponse(request({ "content-length": "1025" }), prepare)).status).toBe(413);
    expect((await backupDownloadResponse(request({}, " ".repeat(1025)), prepare)).status).toBe(413);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("returns retryable busy and sanitized generation failures without any attachment", async () => {
    const busy = await backupDownloadResponse(request(), async () => {
      throw new ApplicationError({ code: "BACKUP_BUSY", httpStatus: 409, retryable: true, message: "Another backup is being prepared." });
    });
    expect(busy.status).toBe(409);
    expect(busy.headers.get("retry-after")).toBe("10");
    const failed = await backupDownloadResponse(request(), async () => { throw new BackupOperationalError("postgresql://private:secret@postgres/source /backups/private.dump"); });
    expect(failed.status).toBe(503);
    expect(failed.headers.get("content-disposition")).toBeNull();
    expect(failed.headers.get("cache-control")).toBe("no-store");
    const payload = await failed.json();
    expect(payload).toMatchObject({ error: { code: "BACKUP_UNAVAILABLE", retryable: true } });
    expect(JSON.stringify(payload)).not.toMatch(/secret|postgresql|private\.dump/);
  });

  it("streams only the completed prepared archive with fresh capture time and no-store attachment headers", async () => {
    const root = path.resolve(".tmp/backup-download-http"); await mkdir(root, { recursive: true });
    const directory = await mkdtemp(path.join(root, "synthetic-"));
    const filename = "scopesigma-synthetic.tar.gz", archivePath = path.join(directory, filename);
    const content = Buffer.from("synthetic archive stream");
    await writeFile(archivePath, content, { flag: "wx" });
    const prepare = vi.fn(async () => ({ archivePath, filename, bytes: content.length, createdAt: "2026-10-03T12:00:00.000Z" }));
    const response = await backupDownloadResponse(request(), prepare);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe(`attachment; filename="${filename}"`);
    expect(response.headers.get("content-type")).toBe("application/gzip");
    expect(response.headers.get("content-length")).toBe(String(content.length));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-backup-created-at")).toBe("2026-10-03T12:00:00.000Z");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(content);
    expect(prepare).toHaveBeenCalledOnce();
  });
});

it("returns a clear non-retryable configuration error through the HTTP route", async () => {
  vi.stubEnv("SCOPESIGMA_BACKUP_LABEL", "bad label");
  const capture = vi.fn(), verify = vi.fn(), archive = vi.fn();
  const response = await backupDownloadResponse(request(), () => createBackupDownload(process.env, { capture, verify, archive }));
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({ error: { code: "INVALID_BACKUP_CONFIGURATION", message: expect.stringContaining("SCOPESIGMA_BACKUP_LABEL"), retryable: false } });
  expect(response.headers.get("content-disposition")).toBeNull();
  expect(capture).not.toHaveBeenCalled();
});

it("returns HTTP 507 with a plain safe message and no-store when backup storage is low", async () => {
  const { BackupSpaceError } = await import("../../scripts/ops/database-recovery");
  const capture = vi.fn().mockRejectedValue(new BackupSpaceError()), verify = vi.fn(), archive = vi.fn();
  const response = await backupDownloadResponse(request(), () => createBackupDownload({ DATABASE_URL: "postgresql://restricted:synthetic@postgres/scopesigma_synthetic" }, { capture, verify, archive }));
  expect(response.status).toBe(507);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const text = await response.text();
  expect(JSON.parse(text)).toMatchObject({ error: { code: "BACKUP_STORAGE_FULL" } });
  expect(text).toContain("Insufficient free space"); expect(text).not.toMatch(/\/backups|postgresql:|\.dump/);
  expect(verify).not.toHaveBeenCalled(); expect(archive).not.toHaveBeenCalled();
});

it("request rejection before capture produces no backup lifecycle events",async()=>{
 const {diagnostics}=await import("./diagnostics");const info=vi.spyOn(diagnostics,"info").mockImplementation(()=>{}),error=vi.spyOn(diagnostics,"error").mockImplementation(()=>{});
 try {expect((await backupDownloadResponse(request({origin:"https://foreign.invalid"}),vi.fn())).status).toBe(403);expect(info).not.toHaveBeenCalled();expect(error).not.toHaveBeenCalled();}finally{vi.restoreAllMocks();}
});

it.each([
  { code: "BACKUP_BUSY", status: 409, outcome: "rejected" },
  { code: "BACKUP_STORAGE_FULL", status: 507, outcome: "failed" },
])("records exactly one completion for $code", async ({ code, status, outcome }) => {
  const { diagnostics } = await import("./diagnostics");
  const info = vi.spyOn(diagnostics, "info").mockImplementation(() => {});
  const warn = vi.spyOn(diagnostics, "warn").mockImplementation(() => {});
  const error = vi.spyOn(diagnostics, "error").mockImplementation(() => {});
  try {
    const response = await backupDownloadResponse(request(), async () => {
      throw new ApplicationError({ code, httpStatus: status, message: "Synthetic failure" });
    });
    expect(response.status).toBe(status);
    expect(info.mock.calls).toMatchObject([[{ action: "backup.started" }]]);
    expect([...warn.mock.calls, ...error.mock.calls]).toMatchObject([[{ action: "backup.finished", outcome }]]);
  } finally { vi.restoreAllMocks(); }
});

it("records cleanup failure separately from a verified successful capture", async () => {
  const fs = await import("node:fs/promises");
  const { diagnostics } = await import("./diagnostics");
  const root = path.resolve(".tmp/backup-download-http");
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, "cleanup-"));
  const archivePath = path.join(directory, "synthetic.tar.gz");
  await fs.writeFile(archivePath, "synthetic");
  // A directory at the partial path causes a real unlink failure even as root.
  await fs.mkdir(`${archivePath}.partial`);
  const warn = vi.spyOn(diagnostics, "warn").mockImplementation(() => {});
  const info = vi.spyOn(diagnostics, "info").mockImplementation(() => {});
  try {
    const response = await backupDownloadResponse(request(), async () => ({ archivePath, filename: "synthetic.tar.gz", bytes: 9, createdAt: "synthetic" }));
    await response.arrayBuffer();
    await expect.poll(() => warn.mock.calls.length).toBe(1);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ action: "backup.archive_cleanup_failed" }));
    expect(info.mock.calls.filter(([row]) => row.action === "backup.finished")).toMatchObject([[{ outcome: "ok" }]]);
  } finally { vi.restoreAllMocks(); await fs.rm(directory, { recursive: true, force: true }); }
});

it.each(["failure", "cancel", "abort"] as const)("backup stream handles %s after its first chunk", async (mode) => {
  const fs = await import("node:fs/promises"), { Readable } = await import("node:stream");
  const { diagnostics } = await import("./diagnostics");
  const { withDiagnostics } = await import("./diagnostics/http");
  const root = path.resolve(".tmp/backup-download-http"); await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, "stream-"));
  const archivePath = path.join(directory, "synthetic.tar.gz"); await fs.writeFile(archivePath, "synthetic");
  const file = await fs.open(archivePath, "r");
  const source = new Readable({ read() {} });
  vi.spyOn(file, "createReadStream").mockReturnValue(source as ReturnType<typeof file.createReadStream>);
  vi.mocked(fs.open).mockResolvedValueOnce(file);
  const error = vi.spyOn(diagnostics, "error").mockImplementation(() => {});
  const info = vi.spyOn(diagnostics, "info").mockImplementation(() => {});
  const abort = new AbortController();
  try {
    const input = new Request(request({ "X-Request-Id": "backup-test" }), { signal: abort.signal });
    const handler = withDiagnostics("/api/backups/download", (request: Request) => backupDownloadResponse(request,
      async () => ({ archivePath, filename: "synthetic.tar.gz", bytes: 9, createdAt: "synthetic" })));
    const response = await handler(input);
    expect(response.status).toBe(200); expect(response.headers.get("content-length")).toBe("9");
    const reader = response.body!.getReader();
    source.push(Buffer.from("first"));
    expect(Buffer.from((await reader.read()).value!).toString()).toBe("first");
    if (mode === "failure") {
      const failure = Object.assign(new Error("private archive path"), { code: "EIO", stack: "Error: private\n at download (/app/src/backup.ts:1:2)" });
      source.destroy(failure);
      await expect(reader.read()).rejects.toBe(failure);
      await expect(reader.read()).rejects.toBe(failure);
      expect(error).toHaveBeenCalledExactlyOnceWith({ action: "http.request", http_route: "/api/backups/download",
        http_method: "POST", http_status: 200, outcome: "failed", request_id: "backup-test",
        error: { name: "Error", code: null, stack: "at download (src/backup.ts:1:2)" } });
      expect(JSON.stringify(error.mock.calls)).not.toContain("private");
    } else {
      if (mode === "cancel") await reader.cancel();
      else { abort.abort(); await reader.read().catch(() => {}); }
      expect(error).not.toHaveBeenCalled();
    }
    await expect.poll(() => source.closed).toBe(true);
    await expect.poll(async () => fs.stat(archivePath).then(() => false, () => true)).toBe(true);
    expect(info.mock.calls.filter(([row]) => row.action === "backup.finished")).toMatchObject([[{ outcome: "ok" }]]);
  } finally {
    source.destroy(); vi.restoreAllMocks(); await file.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
