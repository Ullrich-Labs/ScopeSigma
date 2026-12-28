import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createBackupDownloadArchive } from "@/application/backup-download-service";
import { posixShellWord } from "../../tests/helpers/posix-shell-word";
import { createBackup } from "../../scripts/ops/database-recovery";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL"]);

it("never gives runtime admin material to real pg_dump, pg_restore or tar children", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "scopesigma-env-proof-"));
  const originalPath = process.env.PATH ?? "/usr/bin:/bin";
  const output: string[] = [], secret = "Disposable-never-forwarded-admin-material";
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(value => { output.push(String(value)); return true; });
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(value => { output.push(String(value)); return true; });
  try {
    for (const tool of ["pg_dump", "pg_restore", "tar"]) {
      const file = path.join(directory, tool);
      await writeFile(file, `#!/bin/sh\n[ -z "\${SCOPESIGMA_ADMIN_PASSWORD_HASH+x}" ] && [ -z "\${PURGE_DATABASE_URL+x}" ] || exit 9\nprintf '%s\\n' '${tool}' >> ${posixShellWord(path.join(directory, "called"))}\nPATH=${posixShellWord(originalPath)} exec ${tool} "$@"\n`);
      await chmod(file, 0o700);
    }
    vi.stubEnv("PATH", `${directory}:${originalPath}`); vi.stubEnv("SCOPESIGMA_ADMIN_PASSWORD_HASH", secret); vi.stubEnv("PURGE_DATABASE_URL", secret);
    const backup = await createBackup({ connectionString: process.env.APP_TEST_DATABASE_URL!, directory, sourceRevision: "SYNTHETIC", sourceDirty: "true" });
    expect((await createBackupDownloadArchive(backup.dumpPath, backup.metadataPath, "ScopeSigma-env-proof.tar.gz")).bytes).toBeGreaterThan(0);
    const called = await readFile(path.join(directory, "called"), "utf8");
    for (const tool of ["pg_dump", "pg_restore", "tar"]) expect(called).toContain(tool);
  } finally { vi.unstubAllEnvs(); stdout.mockRestore(); stderr.mockRestore(); await rm(directory, { recursive: true, force: true }); }
  expect(output.join("")).not.toContain(secret);
}, 30000);
