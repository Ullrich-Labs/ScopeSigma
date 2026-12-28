import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBackupDownload } from "@/application/backup-download-service";

vi.mock("@/application/backup-download-service", () => ({ createBackupDownload: vi.fn() }));

const archive = "synthetic backup";
const prepare = vi.mocked(createBackupDownload);
let directory: string;
let backupDownloadResponse: typeof import("@/application/backup-download-http").backupDownloadResponse;
// Loaded after resetModules so the class matches the one the fresh HTTP module checks against.
let BackupOperationalError: typeof import("../../scripts/ops/database-recovery").BackupOperationalError;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "backup-download-admission-"));
  prepare.mockReset();
  prepare.mockImplementation(async () => {
    const capture = await mkdtemp(join(directory, "capture-"));
    const filename = "backup.tar.gz";
    const archivePath = join(capture, filename);
    await writeFile(archivePath, archive);
    return { archivePath, filename, bytes: Buffer.byteLength(archive), createdAt: "2026-01-01T00:00:00.000Z" };
  });
  vi.useFakeTimers({ toFake: ["performance"] });
  vi.resetModules();
  ({ backupDownloadResponse } = await import("@/application/backup-download-http"));
  ({ BackupOperationalError } = await import("../../scripts/ops/database-recovery"));
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(directory, { recursive: true, force: true });
});

function download() {
  // Use the default prepare function so requests share the real module-level admission.
  return backupDownloadResponse(new Request("http://127.0.0.1:3000/api/backups/download", {
    method: "POST",
    headers: { host: "127.0.0.1:3000", "content-type": "application/json" },
    body: "{}",
  }));
}

async function expectDownload() {
  const response = await download();
  expect(response.status).toBe(200);
  expect(response.headers.get("retry-after")).toBeNull();
  expect(await response.text()).toBe(archive);
}

async function expectRateLimited(retryAfter: string) {
  const response = await download();
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe(retryAfter);
  expect(await response.json()).toMatchObject({ error: { code: "BACKUP_RATE_LIMITED" } });
}

it("releases admission after a successful capture and allows another at 60 seconds", async () => {
  await expectDownload();
  await expectRateLimited("60");
  vi.advanceTimersByTime(59_001);
  await expectRateLimited("1");
  vi.advanceTimersByTime(999);
  await expectDownload();
  expect(prepare).toHaveBeenCalledTimes(2);
});

it("releases admission without starting a cooldown when preparation fails", async () => {
  prepare.mockRejectedValueOnce(new BackupOperationalError("Synthetic preparation failure"));
  const response = await download();
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe("10");
  expect(await response.json()).toMatchObject({ error: { code: "BACKUP_UNAVAILABLE" } });
  await expectDownload();
  expect(prepare).toHaveBeenCalledTimes(2);
});
