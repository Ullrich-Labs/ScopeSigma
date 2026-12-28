import { lstat, readdir, readFile, readlink, rename, rm } from "node:fs/promises";
import path from "node:path";

async function sameTree(left: string, right: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([lstat(left), lstat(right)]);
    if (a.isFile() && b.isFile()) {
      const [first, second] = await Promise.all([readFile(left), readFile(right)]);
      return first.equals(second);
    }
    if (a.isSymbolicLink() && b.isSymbolicLink()) return await readlink(left) === await readlink(right);
    if (!a.isDirectory() || !b.isDirectory()) return false;
    const [first, second] = await Promise.all([readdir(left), readdir(right)]);
    first.sort(); second.sort();
    if (first.length !== second.length || first.some((name, index) => name !== second[index])) return false;
    for (const name of first) if (!await sameTree(path.join(left, name), path.join(right, name))) return false;
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Called under the build lock. Identical output must leave unlocked readers' paths intact. */
export async function publishRecoveryWorker(staging: string, output: string): Promise<void> {
  if (await sameTree(staging, output)) {
    await rm(staging, { recursive: true, force: true });
    return;
  }
  const previous = `${output}.old-${process.pid}`;
  await rename(output, previous).catch(async (error: NodeJS.ErrnoException) => {
    // A directory baked into a lower image layer cannot be renamed (overlayfs EXDEV).
    if (error.code === "EXDEV") await rm(output, { recursive: true, force: true });
    else if (error.code !== "ENOENT") throw error;
  });
  await rename(staging, output);
  await rm(previous, { recursive: true, force: true });
}
