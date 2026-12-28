import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

/** Lock Linux builds when flock is installed; retain single-build portability elsewhere. */
export async function withRecoveryWorkerBuildLock<T>(root: string, build: () => Promise<T>, waitSeconds = 120): Promise<T> {
  if (process.platform !== "linux") return build();
  const probe = spawnSync("flock", ["--version"], { stdio: "ignore", windowsHide: true, timeout: 1000 });
  if (probe.error && !["ENOENT", "EACCES"].includes((probe.error as NodeJS.ErrnoException).code ?? "")) throw probe.error;
  if (probe.error || probe.status !== 0) return build();
  const child = spawn("flock", ["--exclusive", "--wait", String(waitSeconds), path.join(root, ".recovery-worker.build.lock"),
    process.execPath, "-e", 'process.stdout.write("LOCKED\\n"); process.stdin.resume();'], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
  const closed = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => resolve(code ?? 1));
  });
  const ready = new Promise<void>(resolve => {
    let output = "";
    child.stdout.setEncoding("utf8").on("data", data => { output += data; if (output.includes("LOCKED\n")) resolve(); });
  });
  let failed = false;
  try {
    await Promise.race([ready, closed.then(code => { throw new Error(`Recovery worker build lock failed (exit ${code}, wait ${waitSeconds}s). ${stderr.trim()}`); })]);
    return await build();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    // Closing the pipe also releases the lock if the parent crashes. Never unlink the
    // lock file: waiters must all lock the same inode, including after a stale holder.
    try {
      child.stdin.end();
      const code = await closed;
      if (code !== 0) throw new Error(`Recovery worker build lock failed (exit ${code}, wait ${waitSeconds}s). ${stderr.trim()}`);
    } catch (releaseError) {
      if (!failed) throw releaseError;
    }
  }
}
