import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { relayOutput, run, signalExit } from "./gate-process.mjs";

// Retry transient download failures only. Apt can return the same exit code
// for a refused mirror connection and a permanently unavailable package.
const transientDownloadFailure = /connection (?:refused|reset|timed out)|could not connect to|failed to connect to|temporary failure resolving|(?:curl: \((?:5|6|7|18|28|52|55|56)\))/i;

export async function buildQualityImage({ signal, build, wait, log }) {
  const backoffMs = [1000, 2000];
  for (let attempt = 0; ; attempt++) {
    if (signal.aborted) return signalExit(signal.reason);
    let downloadFailed = false;
    const tails = { stdout: "", stderr: "" };
    const result = await build((stream, chunk) => {
      if (downloadFailed) return;
      // Match across chunks on each stream. The longest pattern is 27 ASCII
      // characters, so a short suffix suffices even for an unbroken line.
      const text = tails[stream] + chunk.toString("latin1");
      downloadFailed = transientDownloadFailure.test(text);
      tails[stream] = text.slice(-26);
    });
    const backoff = backoffMs[attempt];
    if (!result.code || signal.aborted || backoff === undefined || !downloadFailed) {
      return result.code;
    }
    await log(`Retrying quality image build in ${backoff / 1000}s after a download failure (attempt ${attempt + 2}/${backoffMs.length + 1}).\n`);
    try {
      await wait(backoff, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
      return signalExit(signal.reason);
    }
  }
}

export class DockerGate {
  name = "docker";

  constructor(root, project, env, budget, measure) {
    this.root = root;
    this.env = env;
    this.budget = budget;
    this.measure = measure;
    this.container = `${project}-gate-${process.pid}`;
    this.compose = ["compose", "--project-directory", root, "--env-file", join(root, ".env"),
      "--project-name", project, "-f", join(root, "compose.yaml"), "-f", join(root, "compose.isolated.yaml")];
  }

  async prepare(project, signal, buildOutput, {
    runCommand = run,
    wait = (ms, options) => delay(ms, undefined, options),
  } = {}) {
    const effective = await this.measure("Compose configuration", () => runCommand("docker", [...this.compose, "config", "--format", "json"], {
      env: this.env, signal, capture: true,
    }));
    let name;
    if (effective.code === 0) {
      try { name = JSON.parse(effective.stdout).name; } catch { /* Invalid Compose output. */ }
    }
    if (!name) throw new Error("Cannot read the effective Compose configuration.");
    if (name !== project) throw new Error(`The effective Compose project is '${name}', not '${project}'.`);

    // Plan-only callers have no gate logger. Keep that console relay alive
    // through cancellation so it can flush build diagnostics before exiting.
    const relay = buildOutput ? undefined : relayOutput(undefined, 2);
    const output = buildOutput ?? relay.output;
    const options = { signal, wait, log: message => output.write(message) };
    const commandOptions = { env: this.env, signal, output };
    try {
      const cacheCode = await this.measure("dependency cache", () => buildQualityImage({
        ...options,
        build: async observeOutput => {
          // Stdout holds only the cache tag. Build progress streams on stderr.
          const cache = await runCommand("bash", ["scripts/quality-cache.sh"], {
            ...commandOptions, captureStdout: true, observeOutput,
          });
          if (!cache.code) this.env.QUALITY_DEPENDENCIES = cache.stdout.trim();
          return cache;
        },
      }));
      if (cacheCode) return cacheCode;
      return await this.measure("quality image build", () => buildQualityImage({
        ...options,
        build: observeOutput => runCommand("docker", [...this.compose, "--profile", "tools", "build", "quality"], {
          ...commandOptions, observeOutput,
        }),
      }));
    } finally {
      await relay?.finish();
    }
  }

  runnerEnv() {
    const keys = ["GATE_BASE", "GATE_HEAD", "GATE_CHANGED_PATHS", "GATE_FORCE_FULL", "GATE_PLAN_ONLY",
      "GATE_RELEASE_TAG", "SOURCE_REVISION", "SOURCE_COMMITTED_AT", "SOURCE_DIRTY", "VERIFICATION_MILESTONE",
      "GATE_BACKEND", "GATE_HOST_ARCH", "GATE_HOST_ROLE"];
    if (this.env.TEST_CASE_BUDGET) keys.push("TEST_CASE_BUDGET");
    if (this.env.GATE_SHARD_WORKER) keys.push("GATE_LANES", "SOURCE_TREE");
    for (const name of ["SCOPESIGMA_E2E_WORKERS", "SCOPESIGMA_UNIT_CPUS", "GATE_PROFILE_JSON", "GATE_MEASURE_WORKERS",
      "GATE_LOWEST_WORKERS", "GATE_WORKER_CEILINGS", "GATE_RETRY_LIMIT", "GATE_NIGHTLY_BUDGET_DRIFT"]) {
      if (this.env[name] !== undefined) keys.push(name);
    }
    return keys.flatMap(key => ["-e", key]);
  }

  async plan(signal, capture) {
    const name = this.container.replace(/-gate-(\d+)$/, "-gate-plan-$1");
    const result = await this.measure("gate plan", () => run("docker", [...this.compose, "--profile", "tools", "run", "-T", "--rm", "--no-deps",
      ...this.runnerEnv(), "--name", name, "quality", "pnpm", "verify:tiered"], {
      env: { ...this.env, GATE_PLAN_ONLY: "1" }, signal, capture,
    }));
    if (result.code) await this.remove(name, this.budget.cleanup);
    return result;
  }

  async remove(name, timeout, duringCancel = false) {
    return (await run("docker", ["rm", "-f", name], { env: this.env, timeout, quiet: true, ...(duringCancel ? { reap: 0 } : {}) })).code;
  }

  // The runner publishes only current records to a private per-run bind mount.
  // Keep it under the worktree for Docker Desktop and OrbStack file sharing.
  async execute(signal, output, drain, collect, timedOut = () => false) {
    const temp = join(this.root, ".tmp");
    mkdirSync(temp, { recursive: true });
    if (!lstatSync(temp).isDirectory()) throw new Error("The gate staging parent must be a real directory.");
    const staging = mkdtempSync(join(temp, "gate-"));
    const exported = join(staging, "export");
    try {
      // The parent is private to the host user. The container mounts only
      // its child, which is writable when the host and container UIDs differ.
      mkdirSync(exported);
      chmodSync(exported, 0o777);
      // Precreate the only directory exported by the runner so the host can
      // remove files created by the container's root user on Linux.
      const lanes = join(exported, "lanes");
      mkdirSync(lanes);
      chmodSync(lanes, 0o777);
      const mount = process.platform === "win32" ? exported.replaceAll("\\", "/") : exported;
      const result = await run("docker", [...this.compose, "--profile", "tools", "run", "--name", this.container,
        ...this.runnerEnv(), "--volume", `${mount}:/gate-evidence`, "-e", "GATE_EXPORT_DIRECTORY=/gate-evidence",
        "quality", "pnpm", "verify:tiered"], {
        env: this.env, signal, output, drain, stdin: "inherit",
        cancel: async ({ terminate, exited, completed }) => {
          if (process.platform !== "win32") terminate("SIGTERM");
          const deadline = performance.now() + this.budget.cleanup;
          while (!exited() && performance.now() < deadline) {
            await this.remove(this.container, Math.max(1, Math.min(this.budget.remove, deadline - performance.now())), true);
            if (!exited()) await Promise.race([completed, delay(100, undefined, { ref: false })]);
          }
          if (!exited()) {
            if (process.platform !== "win32") terminate("SIGTERM");
            await Promise.race([completed, delay(this.budget.term, undefined, { ref: false })]);
          }
        },
      });
      let oomKilled = false;
      if (!signal.aborted && result.code === 137) {
        const inspect = await run("docker", ["inspect", "--format", "{{.State.OOMKilled}}", this.container],
          { env: this.env, signal, capture: true, timeout: this.budget.remove });
        oomKilled = inspect.code === 0 && inspect.stdout.trim() === "true";
      }
      if (!signal.aborted || timedOut()) collect(exported, oomKilled);
      return result.code;
    } finally {
      const interrupted = signal.aborted;
      const removed = await this.remove(this.container, interrupted ? this.budget.remove : this.budget.cleanup);
      rmSync(staging, { recursive: true, force: true });
      if (removed && !signal.aborted) {
        await relayOutput(signal, 2).finish(`WARNING: could not remove gate container ${this.container}\n`);
      }
    }
  }
}
