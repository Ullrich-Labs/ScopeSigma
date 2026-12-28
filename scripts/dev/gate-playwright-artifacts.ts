import { constants } from "node:fs";
import { chmod, chown, copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const maxBytes = 25 * 1024 * 1024;
const maxFiles = 100;
const artifactName = /^(?:error-context\.md|test-failed-\d+\.png|trace\.zip)$/;

async function copyFailureArtifacts(source: string, exportDirectory: string) {
  const root = await lstat(source).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!root?.isDirectory()) return;

  const owner = await lstat(exportDirectory);
  const lanes = join(exportDirectory, "lanes");
  if (!owner.isDirectory() || await realpath(exportDirectory) !== resolve(exportDirectory)
    || !(await lstat(lanes)).isDirectory()) {
    throw new Error("Playwright artifact export requires real evidence and lane directories.");
  }
  const destination = join(lanes, "e2e-artifacts");
  const needsChown = process.getuid?.() === 0;
  let destinationCreated = false;
  let files = 0;
  let bytes = 0;
  for (const folder of (await readdir(source)).sort()) {
    const testOutput = join(source, folder);
    if (!(await lstat(testOutput)).isDirectory()) continue;
    const target = join(destination, folder);
    let targetCreated = false;
    for (const name of (await readdir(testOutput)).sort()) {
      if (!artifactName.test(name)) continue;
      const from = join(testOutput, name);
      const file = await lstat(from);
      if (!file.isFile() || file.nlink !== 1 || bytes + file.size > maxBytes) continue;
      // Create directories exclusively so a pre-existing directory or symlink is refused.
      // The host must be able to remove directories made by a root container.
      if (!destinationCreated) {
        await mkdir(destination);
        if (needsChown) await chown(destination, owner.uid, owner.gid);
        destinationCreated = true;
      }
      if (!targetCreated) {
        await mkdir(target);
        if (needsChown) await chown(target, owner.uid, owner.gid);
        targetCreated = true;
      }
      const to = join(target, name);
      await copyFile(from, to, constants.COPYFILE_EXCL);
      await chmod(to, 0o644);
      bytes += file.size;
      if (++files === maxFiles) return;
    }
  }
}

export async function runWithPlaywrightArtifacts(
  exportDirectory: string,
  run: (outputDir: string) => Promise<number>,
): Promise<number> {
  const scratch = await mkdtemp(join(tmpdir(), "gate-playwright-"));
  try {
    const output = join(scratch, "test-results");
    const code = await run(output);
    if (code !== 0) {
      try {
        await copyFailureArtifacts(output, exportDirectory);
      } catch (error) {
        console.error("Could not export Playwright failure artifacts:", error);
      }
    }
    return code;
  } finally {
    try {
      await rm(scratch, { recursive: true, force: true });
    } catch (error) {
      console.error("Could not clean up Playwright scratch directory:", error);
    }
  }
}
