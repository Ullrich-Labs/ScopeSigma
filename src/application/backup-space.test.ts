import { mkdir, mkdtemp, truncate, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { assertBackupSpace, BackupSpaceError } from "../../scripts/ops/database-recovery";

it("uses available blocks and a 2 GiB floor when no dump exists, failing closed on statfs failure", async () => {
  const root = path.resolve(".tmp/backup-space"); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "reserve-"));
  await expect(assertBackupSpace(directory, async () => ({ bavail: 2n * 1024n ** 3n - 1n, bsize: 1n }))).rejects.toBeInstanceOf(BackupSpaceError);
  await expect(assertBackupSpace(directory, async () => ({ bavail: 2 * 1024 ** 3, bsize: 1 }))).resolves.toBeUndefined();
  await expect(assertBackupSpace(directory, vi.fn().mockRejectedValue(new Error("statfs unavailable")))).rejects.toThrow("statfs unavailable");
});
it("requires three times the newest regular dump, ignoring older larger dumps and other files", async () => {
  const root = path.resolve(".tmp/backup-space"); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "newest-"));
  for (const [name, size, stamp] of [["old.dump", 4 * 1024 ** 3, 1], ["new.dump", 1024 ** 3, 2], ["archive.tar.gz", 8 * 1024 ** 3, 3]] as const) {
    const file = path.join(directory, name); await writeFile(file, ""); await truncate(file, size); await utimes(file, stamp, stamp);
  }
  const stats = vi.fn(async () => ({ bavail: 3 * 1024 ** 3, bsize: 1 }));
  await expect(assertBackupSpace(directory, stats)).resolves.toBeUndefined(); expect(stats).toHaveBeenCalledWith(directory);
  await expect(assertBackupSpace(directory, async () => ({ bavail: 3 * 1024 ** 3 - 1, bsize: 1 }))).rejects.toBeInstanceOf(BackupSpaceError);
});

it.each([0, 1])("candidate growth preserves real backup admission after acceptance or refusal (previous %s GiB)", async previous => {
  const { downloadByteBudget } = await import("../../scripts/ops/database-recovery");
  const gib = 1024n ** 3n, free = 10n * gib;
  const root = path.resolve(".tmp/backup-space"); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "growth-"));
  if (previous) { await writeFile(path.join(directory, "old.dump"), ""); await truncate(path.join(directory, "old.dump"), Number(gib)); await utimes(path.join(directory, "old.dump"), 1, 1); }
  // Admission projects the estimate into the very same growing-reserve bound.
  expect(() => downloadByteBudget(free, BigInt(previous) * gib, 3n * gib)).toThrow("Insufficient");
  await expect(assertBackupSpace(directory, async () => ({ bavail: free, bsize: 1n })) ).resolves.toBeUndefined();
  const budget = downloadByteBudget(free, BigInt(previous) * gib, gib);
  const candidate = path.join(directory, "accepted.dump"); await writeFile(candidate, ""); await truncate(candidate, Number(budget));
  const remaining = free - budget - 1024n * 1024n;
  expect(remaining).toBeGreaterThanOrEqual(6n * budget);
  await expect(assertBackupSpace(directory, async () => ({ bavail: remaining, bsize: 1n }))).resolves.toBeUndefined();
});

it.each([
  [5n * 1024n ** 3n, 0n],
  [20n * 1024n ** 3n, 2n * 1024n ** 3n],
  [10n * 1024n ** 3n, 1024n ** 3n],
  [20n * 1024n ** 3n, 0n],
])("largest admitted candidate packages and preserves real backup admission (free %s, previous %s)", async (free, previous) => {
  const { downloadByteBudget, archiveHeadroom, DOWNLOAD_METADATA_ALLOWANCE, writeDownloadChunk } = await import("../../scripts/ops/database-recovery");
  const root = path.resolve(".tmp/backup-space"); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "archive-boundary-"));
  const c = downloadByteBudget(free, previous, 1n), m = DOWNLOAD_METADATA_ALLOWANCE;
  const dump = path.join(directory, "candidate.dump"); await writeFile(dump, ""); await truncate(dump, Number(c));
  const remaining = free - c - m, headroom = archiveHeadroom(c, m);
  await expect(assertBackupSpace(directory, async () => ({ bavail: remaining, bsize: 1n }), 2, headroom)).resolves.toBeUndefined();
  const reserve = [2n * 1024n ** 3n, 3n * previous, 3n * c].reduce((a, b) => a > b ? a : b);
  expect(remaining - headroom).toBeGreaterThanOrEqual(2n * reserve);
  const nextReserve = [2n * 1024n ** 3n, 3n * previous, 3n * (c + 1n)].reduce((a, b) => a > b ? a : b);
  expect(free - (c + 1n) - m - archiveHeadroom(c + 1n, m)).toBeLessThan(2n * nextReserve);
  const write = vi.fn();
  await expect(writeDownloadChunk(-1, Buffer.alloc(1), c, c, write)).rejects.toBeInstanceOf(BackupSpaceError);
  expect(write).not.toHaveBeenCalled();
  await expect(assertBackupSpace(directory, async () => ({ bavail: remaining - headroom, bsize: 1n }))).resolves.toBeUndefined();
});

it("refuses actual metadata above the allowance before accepting the pair", async () => {
  const { downloadByteBudget, DOWNLOAD_METADATA_ALLOWANCE } = await import("../../scripts/ops/database-recovery");
  const free = 10n * 1024n ** 3n, previous = 1024n ** 3n;
  const c = downloadByteBudget(free, previous, 1n);
  expect(() => downloadByteBudget(free, previous, c, DOWNLOAD_METADATA_ALLOWANCE + 10n)).toThrow("Insufficient");
});
