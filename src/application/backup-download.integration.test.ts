import { mkdir, mkdtemp, open, readdir, realpath, rm, stat, statfs, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { backupDownloadResponse } from "@/application/backup-download-http";
import { createBackupDownload, createBackupDownloadArchive } from "@/application/backup-download-service";
import { assertBackupSpace, BackupBusyError, BackupSpaceError, createBackup, readVerifiedBackup } from "../../scripts/ops/database-recovery";
import { platformCasesUnavailable } from "../../config/test-platform-selection";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const platformCasesSkipped = platformCasesUnavailable("src/application/backup-download.integration.test.ts", "N9 tmpfs and ENOSPC (three cases)");

async function fixture() {
  const connectionString = process.env.APP_TEST_DATABASE_URL;
  if (!connectionString || !process.env.TEST_DATABASE_URL) throw new Error("Backup verification requires the synthetic application/admin test database URLs.");
  const root = path.resolve(".tmp/backup-download-integration"); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "capture-"));
  const options = { connectionString, directory, sourceRevision: "SYNTHETIC-BACKUP-LOCK-TEST", sourceDirty: "true", serializeCapture: true };
  return { options, adminUrl: process.env.TEST_DATABASE_URL };
}

describe.sequential("Backup capture session ownership", () => {
  it("refuses a first download before creating a partial dump when its estimate exceeds the budget", async () => {
    const { options } = await fixture();
    await expect(createBackup({ ...options, downloadBudget: true, spaceReserveMultiplier: 2,
      statfs: async () => ({ bavail: 4n * 1024n ** 3n + 1n, bsize: 1n }) })).rejects.toBeInstanceOf(BackupSpaceError);
    expect(await readdir(options.directory)).toEqual([]);
  });
  it("serializes actual restricted-role captures on the snapshot session and releases the slot", async () => {
    const { options } = await fixture();
    await createBackup({ ...options, onProgress: async () => {
      await expect(createBackup(options)).rejects.toBeInstanceOf(BackupBusyError);
    } });
    const next = await createBackup(options);
    await expect(readVerifiedBackup(next.dumpPath)).resolves.toMatchObject({ status: "COMPLETE" });
  }, 30_000);

  it("fails the download after its snapshot/lock session dies, retains no completed pair, and permits a later fresh capture", async () => {
    const { options, adminUrl } = await fixture();
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      const request = new Request("http://127.0.0.1:3000/api/backups/download", { method: "POST", headers: { host: "127.0.0.1:3000", "content-type": "application/json" }, body: "{}" });
      const response = await backupDownloadResponse(request, () => createBackupDownload({ DATABASE_URL: options.connectionString, BACKUP_DIRECTORY: options.directory }, {
        capture: input => createBackup({ ...input, onProgress: async () => {
          const killed = await admin.query<{ terminated: boolean }>(`select pg_terminate_backend(pid) as terminated from pg_stat_activity
            where datname=current_database() and application_name='scopesigma-recovery' and usename=$1`, [decodeURIComponent(new URL(options.connectionString).username)]);
          expect(killed.rows).toEqual([{ terminated: true }]);
        } }), verify: readVerifiedBackup, archive: createBackupDownloadArchive,
      }));
      expect(response.status).toBe(503);
      expect(response.headers.get("content-disposition")).toBeNull();
      expect(await response.json()).toMatchObject({ error: { code: "BACKUP_UNAVAILABLE", retryable: true } });
      expect((await readdir(options.directory)).filter(name => name.endsWith(".dump.json") || name.endsWith(".tar.gz"))).toEqual([]);
      const next = await createBackup(options);
      await expect(readVerifiedBackup(next.dumpPath)).resolves.toMatchObject({ status: "COMPLETE" });
    } finally { await admin.end(); }
  }, 30_000);
});

it("refuses low storage in the real shared capture before a snapshot or artifact exists", async () => {
  const { options } = await fixture();
  let snapshot = false;
  await expect(createBackup({ ...options, statfs: async () => ({ bavail: 0, bsize: 4096 }), onProgress: async () => { snapshot = true; } })).rejects.toMatchObject({ name: "BackupSpaceError" });
  expect(snapshot).toBe(false); expect(await readdir(options.directory)).toEqual([]);
});

// Compose mounts a dedicated 64 MiB filesystem for these disk-full cases.
async function withFullTmpfs(action: (directory: string, fill: () => Promise<void>) => Promise<void>) {
  const root = process.env.SCOPESIGMA_N9_TMPFS;
  const requirement = "N9 requires SCOPESIGMA_N9_TMPFS to point to a dedicated tmpfs (at most 128 MiB) distinct from /dev/shm.";
  if (!root || !path.isAbsolute(root)) throw new Error(requirement);
  const mount = await realpath(root).catch(() => { throw new Error(requirement); });
  const [space, device, parent, sharedMemory] = await Promise.all([
    statfs(mount), stat(mount), stat(path.dirname(mount)), stat("/dev/shm"),
  ]);
  const tmpfsMagic = 0x01021994; // Linux TMPFS_MAGIC.
  const capacity = space.blocks * space.bsize;
  // Linux reports zero blocks when a tmpfs has no size limit.
  if (space.type !== tmpfsMagic || capacity <= 0 || capacity > 128 * 1024 * 1024 || device.dev === sharedMemory.dev
    // The configured directory must itself be the mount, not a folder on a shared tmpfs.
    || device.dev === parent.dev) {
    throw new Error(requirement);
  }
  const directory = await mkdtemp(path.join(mount, "capture-"));
  const fill = async () => {
    const file = await open(path.join(directory, "ballast"), "wx");
    try {
      const block = Buffer.alloc(64 * 1024);
      for (;;) await file.write(block);
    } catch (error) { expect(error).toMatchObject({ code: "ENOSPC" }); }
    finally { await file.close(); }
  };
  try { await action(directory, fill); }
  finally { await rm(directory, { recursive: true, force: true }); }
}
it.skipIf(platformCasesSkipped)("N9 rejects a symlink to a subdirectory of its dedicated tmpfs", async () => {
  const root = process.env.SCOPESIGMA_N9_TMPFS!;
  const subdirectory = await mkdtemp(path.join(root, "symlink-target-"));
  const links = await mkdtemp("/tmp/n9-link-");
  const link = path.join(links, "target");
  try {
    await symlink(subdirectory, link);
    process.env.SCOPESIGMA_N9_TMPFS = link;
    await expect(withFullTmpfs(async () => {})).rejects.toThrow("N9 requires SCOPESIGMA_N9_TMPFS");
  } finally {
    process.env.SCOPESIGMA_N9_TMPFS = root;
    await rm(links, { recursive: true, force: true });
    await rm(subdirectory, { recursive: true, force: true });
  }
});

function downloadRequest() {
  return new Request("http://localhost/api/backups/download", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: "{}" });
}

it.skipIf(platformCasesSkipped)("N9 actual ENOSPC after capture admission returns 507 and leaves no verifiable backup", async () => {
  const { options } = await fixture();
  await withFullTmpfs(async (directory, fill) => {
    const response = await backupDownloadResponse(downloadRequest(), () => createBackupDownload({ DATABASE_URL: options.connectionString, BACKUP_DIRECTORY: directory }, {
      capture: input => createBackup({ ...input, statfs: async () => ({ bavail: 5 * 1024 ** 3, bsize: 1 }), onProgress: fill }),
      verify: readVerifiedBackup, archive: createBackupDownloadArchive,
    }));
    expect(response.status).toBe(507);
    expect(await response.json()).toMatchObject({ error: { code: "BACKUP_STORAGE_FULL" } });
    const entries = await readdir(directory);
    expect(entries.filter(name => name.endsWith(".dump.json") || name.endsWith(".tar.gz"))).toEqual([]);
    expect(entries.filter(name => name.endsWith(".dump"))).toHaveLength(0);
    for (const name of entries.filter(name => name.endsWith(".dump"))) await expect(readVerifiedBackup(path.join(directory, name))).rejects.toThrow();
  });
  const recovered = await createBackup(options);
  await expect(readVerifiedBackup(recovered.dumpPath)).resolves.toMatchObject({ status: "COMPLETE" });
}, 20_000);

it.skipIf(platformCasesSkipped)("download reserve refuses full storage; direct tar ENOSPC cleans partial and retains the original pair", async () => {
  const { options } = await fixture();
  await withFullTmpfs(async (directory, fill) => {
    const pair = await createBackup({ ...options, directory, statfs: async () => ({ bavail: 4 * 1024 ** 3, bsize: 1 }) });
    await fill();
    const response = await backupDownloadResponse(downloadRequest(), () => createBackupDownload({ DATABASE_URL: options.connectionString }, {
      capture: async () => pair, verify: readVerifiedBackup, archive: createBackupDownloadArchive,
    }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "BACKUP_PACKAGING_FAILED" } });
    const entries = await readdir(directory);
    expect(entries.filter(name => name.endsWith(".tar.gz"))).toEqual([]);
    expect(entries.filter(name => name.endsWith(".tar.gz.partial"))).toHaveLength(0);
    await expect(createBackupDownloadArchive(pair.dumpPath, pair.metadataPath, "ScopeSigma-2026-11-13-1200-abcdef12.tar.gz")).rejects.toBeInstanceOf(BackupSpaceError);
    expect((await readdir(directory)).filter(name => name.endsWith(".tar.gz.partial"))).toEqual([]);
    await expect(readVerifiedBackup(pair.dumpPath)).resolves.toMatchObject({ status: "COMPLETE" });
    const client = new Client({ connectionString: options.connectionString }); await client.connect();
    try { expect((await client.query("select count(*)::int as count from projects")).rows[0].count).toBeGreaterThanOrEqual(0); }
    finally { await client.end(); }
  });
}, 20_000);

it("N9 guard refusal is HTTP 507 with no files; an unpaired dump is never a verified backup", async () => {
  const { options } = await fixture();
  const response = await backupDownloadResponse(downloadRequest(), () => createBackupDownload({ DATABASE_URL: options.connectionString, BACKUP_DIRECTORY: options.directory }, {
    capture: input => createBackup({ ...input, statfs: async () => ({ bavail: 0, bsize: 4096 }) }), verify: readVerifiedBackup, archive: createBackupDownloadArchive,
  }));
  expect(response.status).toBe(507);
  expect(await response.json()).toMatchObject({ error: { code: "BACKUP_STORAGE_FULL" } });
  expect(await readdir(options.directory)).toEqual([]);
  const orphan = path.join(options.directory, "synthetic.dump"); await writeFile(orphan, "PGDMP partial");
  await expect(readVerifiedBackup(orphan)).rejects.toMatchObject({ code: "ENOENT" });
});

it("aborts an over-budget pg_dump and removes its unverified partial pair with HTTP 507", async () => {
  const { options } = await fixture();
  const client = new Client({ connectionString: options.connectionString }); await client.connect();
  let budget: number;
  try { budget = Number((await client.query("select pg_database_size(current_database())::text as bytes")).rows[0].bytes) + 1024; }
  finally { await client.end(); }
  const tools = await mkdtemp(path.join(path.dirname(options.directory), "budget-tools-"));
  // A real child process deliberately exceeds the admitted estimate. No valid dump
  // can reach verification: the writer must kill it and unlink its partial pair.
  await writeFile(path.join(tools, "pg_dump"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 'pg_dump (PostgreSQL) 19.0'; else head -c ${budget + 65536} /dev/zero; fi\n`, { mode: 0o755 });
  const previous = process.env.PATH;
  process.env.PATH = `${tools}:${previous}`;
  try {
    const response = await backupDownloadResponse(downloadRequest(), () => createBackupDownload({ DATABASE_URL: options.connectionString, BACKUP_DIRECTORY: options.directory }, {
      capture: input => createBackup({ ...input, statfs: async () => ({ bavail: 4n * 1024n ** 3n + 4n * 1024n * 1024n + 3n * BigInt(budget), bsize: 1n }) }),
      verify: readVerifiedBackup, archive: createBackupDownloadArchive,
    }));
    expect(response.status).toBe(507);
    expect(await readdir(options.directory)).toEqual([]);
    await expect(assertBackupSpace(options.directory, async () => ({ bavail: 4n * 1024n ** 3n + 4n * 1024n * 1024n + 3n * BigInt(budget), bsize: 1n }))).resolves.toBeUndefined();
  } finally { process.env.PATH = previous; await rm(tools, { recursive: true, force: true }); }
}, 30000);
