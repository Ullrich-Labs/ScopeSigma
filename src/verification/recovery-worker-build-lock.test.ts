import { spawn } from "node:child_process";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { withRecoveryWorkerBuildLock } from "../../scripts/dev/recovery-worker-build-lock";
import { platformCasesUnavailable } from "../../config/test-platform-selection";

const platformCasesSkipped = platformCasesUnavailable("src/verification/recovery-worker-build-lock.test.ts", "Linux build-lock behavior (five cases)");

it.skipIf(platformCasesSkipped)("serializes concurrent worker builds through both rename publication steps", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scopesigma-worker-build-lock-"));
  const output = path.join(root, ".recovery-worker");
  const events: string[] = [];
  try {
    await mkdir(output);
    await writeFile(path.join(output, "worker"), "old");
    const build = (name: string) => withRecoveryWorkerBuildLock(root, async () => {
      events.push(`${name}:start`);
      const staging = path.join(root, `staging-${name}`), previous = path.join(root, `previous-${name}`);
      await mkdir(staging);
      await writeFile(path.join(staging, "worker"), name);
      await rename(output, previous);
      // Yield exactly while publication has moved the old tree out of the way.
      await new Promise(resolve => setTimeout(resolve, 30));
      await rename(staging, output);
      await rm(previous, { recursive: true });
      events.push(`${name}:finish`);
    });
    await Promise.all([build("a"), build("b")]);
    expect(events).toEqual(events[0] === "a:start" ? ["a:start", "a:finish", "b:start", "b:finish"] : ["b:start", "b:finish", "a:start", "a:finish"]);
    expect(await readFile(path.join(output, "worker"), "utf8")).toBe(events[2]!.slice(0, 1));
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.skipIf(platformCasesSkipped)("bounds a competing build's wait and releases after a failed build", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scopesigma-worker-build-wait-"));
  let acquired!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { acquired = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const first = withRecoveryWorkerBuildLock(root, async () => { acquired(); await held; });
  try {
    await entered;
    await expect(withRecoveryWorkerBuildLock(root, async () => { throw new Error("must not enter"); }, 0.05)).rejects.toThrow(/build lock failed/);
  } finally { release(); await first; }
  try {
    await expect(withRecoveryWorkerBuildLock(root, async () => { throw new Error("failed build"); })).rejects.toThrow("failed build");
    expect(await withRecoveryWorkerBuildLock(root, async () => "published", 1)).toBe("published");
  } finally { await rm(root, { recursive: true, force: true }); }
});


it.skipIf(platformCasesSkipped)("releases a crashed build's lock without deleting the retained lock inode", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scopesigma-worker-build-crash-"));
  const moduleUrl = pathToFileURL(path.resolve("scripts/dev/recovery-worker-build-lock.ts")).href;
  const worker = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import { withRecoveryWorkerBuildLock } from ${JSON.stringify(moduleUrl)};
     await withRecoveryWorkerBuildLock(${JSON.stringify(root)}, async () => {
       process.stdout.write("ENTERED"); await new Promise(() => {});
     });`], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    await Promise.race([once(worker.stdout, "data"), once(worker, "close").then(() => { throw new Error("build exited before acquiring lock"); })]);
    const closed = once(worker, "close");
    worker.kill("SIGKILL");
    await closed;
    expect(await withRecoveryWorkerBuildLock(root, async () => "resumed", 1)).toBe("resumed");
  } finally { worker.kill("SIGKILL"); await rm(root, { recursive: true, force: true }); }
});

it("preserves an unlocked single build when flock is unavailable", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "scopesigma-worker-no-flock-"));
  const originalPath = process.env.PATH;
  process.env.PATH = root; // Empty fixture directory: no flock binary to execute.
  try {
    expect(await withRecoveryWorkerBuildLock(root, async () => "single build")).toBe("single build");
  } finally {
    process.env.PATH = originalPath;
    await rm(root, { recursive: true, force: true });
  }
});


it.skipIf(platformCasesSkipped).each([true, false])("preserves the primary build error when lock release fails (build fails=%s)", async fails => {
  const root = await mkdtemp(path.join(tmpdir(), "worker-release-error-"));
  const originalPath = process.env.PATH;
  const failure = new Error("original compilation failure");
  await writeFile(path.join(root, "flock"), `#!${process.execPath}

    if (process.argv.includes("--version")) process.exit(0);
    process.stdout.write("LOCKED\\n");
    process.stdin.resume(); process.stdin.on("end", () => { process.exitCode = 7; });
  `, { mode: 0o700 });
  process.env.PATH = `${root}${path.delimiter}${originalPath ?? ""}`;
  try {
    const result = withRecoveryWorkerBuildLock(root, async () => { if (fails) throw failure; });
    if (fails) await expect(result).rejects.toBe(failure);
    else await expect(result).rejects.toThrow("build lock failed (exit 7");
  } finally {
    if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
    await rm(root, { recursive: true, force: true });
  }
});
