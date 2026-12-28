import { createHash, randomBytes } from "node:crypto";
import { closeSync, cpSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { formerNameFindings, formerNamePolicyPath, hasFormerNamePolicy } from "./check-former-names.mjs";
import { selectGate } from "../../src/verification/gate-classification.mjs";
import { profilePath, readProfile, writeProfile } from "./gate-profile.mjs";
import { classifyResourceFailure, downscale, kernelOomKillDelta, maxDownscales, observeMemory, oomKillDelta, pureUnitWorkers, resourceExitCode, resourcePressure, sizeWorkers, workerKinds } from "./gate-resources.mjs";
import { DockerGate } from "./gate-docker.mjs";
import { relayOutput, run, signalExit } from "./gate-process.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");
process.chdir(root);
const env = { ...process.env };
const cancellation = new AbortController();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => cancellation.abort(signal));
}
const { signal: operatorSignal } = cancellation;
let deadline = new AbortController();
let signal = AbortSignal.any([operatorSignal, deadline.signal]);
// The slowest recorded full gate took 32 m 25 s (3f19dc7f, November delivery log).
const fullGateBaselineMs = (32 * 60 + 25) * 1000;
// Allow at least 20 minutes beyond that baseline, then round up to 15 minutes.
const quarterHourMs = 15 * 60_000;
const fullGateTimeoutMs = Math.ceil((fullGateBaselineMs + 20 * 60_000) / quarterHourMs) * quarterHourMs;
const changeGateTimeoutMs = 10 * 60_000;
let gateTimeoutMs = changeGateTimeoutMs;
const timeoutMessage = () => `Exceeded the ${gateTimeoutMs / 60_000}-minute overall gate timeout`;
// Verification uses the 18 m 28 s command time from the later same-host run.
const timingBaselines = {
  "Git query": 30_000, "cleanup configuration": 30_000, "isolated environment": 30_000,
  "Compose configuration": 30_000, "dependency cache": 180_000, "quality image build": 180_000,
  "gate plan": 300_000, verification: 1_108_000,
};
const steps = [];
async function measure(step, work, excludedMs = () => 0) {
  const started = performance.now();
  try { return await work(); }
  finally {
    const durationMs = Math.round(performance.now() - started - excludedMs());
    const baselineMs = timingBaselines[step];
    const warningAtMs = Math.max(baselineMs * 2, baselineMs + 2_000);
    steps.push({ step, durationMs, baselineMs, warningAtMs, flagged: durationMs > warningAtMs });
  }
}
const json = (directory, name) => JSON.parse(readFileSync(join(directory, name), "utf8"));
const text = (directory, name, value, options) => writeFileSync(join(directory, name), value, options);
const display = (message, fd = 1) => relayOutput(operatorSignal, fd).finish(message);
const warning = message => display(`${message}\n`, 2);

function parse(args) {
  const flags = { milestone: "m7", "shard-plan": "balanced" };
  while (args.length) {
    const argument = args.shift();
    if (!argument.startsWith("--")) return;
    const flag = argument.slice(2);
    if (["full", "plan", "shards"].includes(flag)) flags[flag] = "1";
    else if (["base", "milestone", "shard-plan"].includes(flag) && args.length) flags[flag] = args.shift();
    else return;
  }
  if (flags.base) return flags;
}

async function git(args, error) {
  const result = await measure("Git query", () => run("git", args, { env, signal, capture: true }));
  if (result.code) throw new Error(error ?? (result.stderr.trim() || `git ${args[0]} failed`));
  return result.stdout.replace(/(?:\r?\n)+$/, "");
}

function initEvidence(evidence, worker) {
  mkdirSync(evidence, { recursive: true });
  if (readdirSync(evidence).length) throw new Error(`Gate requires an empty evidence directory: ${evidence}`);
  // Claim the directory before writing any other record.
  text(evidence, "gate-exit", worker ? "shard-worker\n" : "pending\n", { flag: "wx" });
  const token = randomBytes(16).toString("hex");
  text(evidence, "gate-finalize.sha256", createHash("sha256").update(`${token}\n`).digest("hex") + "\n");
  return token;
}

function gateLog(evidence, drain) {
  let descriptor, error;
  const relay = relayOutput(operatorSignal, 1, drain);
  const path = join(evidence, "gate.log");
  function record(chunk) {
    try {
      if (!error) {
        descriptor ??= openSync(path, "a");
        writeSync(descriptor, chunk);
      }
    } catch (cause) {
      error = cause;
    }
  }
  const output = new Writable({
    write(chunk, _encoding, done) {
      record(chunk);
      // The relay drops a stalled console after the drain budget. Keep
      // recording the producer's output through that failure.
      relay.output.write(chunk, done);
    },
  });
  return {
    output,
    async finish() {
      output.end();
      await finished(output);
      if (descriptor === undefined && !error) record(Buffer.alloc(0));
      if (descriptor !== undefined) closeSync(descriptor);
      const stdoutFailed = await relay.finish();
      return { stdoutFailed, error };
    },
  };
}

const causes = {
  compose: "Compose exit or gate output write failure (gate.log or stdout)",
  collection: "Gate evidence collection failed",
  shard: "Shard orchestration failed or did not produce combined evidence",
  "shard-log": "Sharded gate output write failure (gate.log or stdout)",
  "shard-interrupted": "Sharded gate interrupted",
};

function reconcile(evidence, code, mode, metadata, tier, sharded = false, refusal = false) {
  let record = {};
  if (sharded || mode !== "collection" || tier) {
    try { record = json(evidence, "gate-run.json"); } catch { /* Missing or malformed output. */ }
    if (!record || typeof record !== "object" || Array.isArray(record)) record = {};
  }
  const interrupted = mode === "shard-interrupted" || (sharded && mode === "deadline");
  const invalidate = sharded && (interrupted || !["PASS", "FAIL", "RUNNER_ERROR"].includes(record.result) || (code && mode === "shard" && record.result === "PASS"));
  if (sharded || mode === "collection" || mode === "deadline") {
    Object.assign(record, metadata, {
      schema: tier === "change" ? "scopesigma-gate-run/2" : "scopesigma-gate-run/1", tier: tier || "full",
      ...(tier === "change" ? { host: env.GATE_HOST_ROLE || record.host || "unassigned", lanes: record.lanes ?? [] } : {}),
      generatedAt: sharded ? new Date().toISOString() : record.generatedAt ?? new Date().toISOString(),
      ...(sharded ? { interrupted } : {}),
    });
  }
  if (invalidate || (code && record.result !== "RUNNER_ERROR" && (mode === "collection" || mode === "deadline" || record.result !== "FAIL"))) {
    code ||= 1;
    record.result = "FAIL";
    const cause = mode === "deadline" ? timeoutMessage() : causes[mode];
    record.error = `${cause}${refusal ? " (status writer refused evidence)" : ""} (gate wrapper exit ${code})`;
  }
  // Also annotate records already marked FAIL by the container.
  text(evidence, "gate-run.json", JSON.stringify({ ...record, backend: env.GATE_BACKEND, hostArch: env.GATE_HOST_ARCH }, null, 2) + "\n");
  if (record.result === "RUNNER_ERROR") return resourceExitCode;
  return (code === resourceExitCode ? 1 : code) || Number(record.result === "FAIL");
}

async function finalize(evidence, token, code, metadata, tier, sharded) {
  // Finish recording the gate result even when the operator interrupts display.
  function post(exit, finalizePass = false) {
    // Allow both GitHub requests their maximum 99.999 s plus local validation.
    return run("bash", ["scripts/gate-status.sh", "post", evidence, ...(finalizePass ? ["--finalize-pass"] : [])], {
      outputSignal: operatorSignal, timeout: 210000,
      env: { ...env, GATE_EXIT_CODE: String(exit), ...(finalizePass ? { GATE_FINALIZE_TOKEN: token } : {}) },
    });
  }
  if (env.GATE_MEASURE_WORKERS === "1") {
    text(evidence, "gate-exit", `${code}\n`);
    return code;
  }
  if (code === 0 && metadata.sourceDirty === "false") {
    const status = await post(0, true);
    if (readFileSync(join(evidence, "gate-exit"), "utf8") === "0\n") return 0;
    code = reconcile(evidence, 1, "collection", metadata, tier, sharded, status.code === 2);
    try { renameSync(join(evidence, "shard.json"), join(evidence, "refused-shard.json")); } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  text(evidence, "gate-exit", `${code}\n`);
  await post(code);
  return code;
}

function collect(staging, evidence, { base, head }, worker) {
  function copy(name, recursive = false) {
    try {
      const destination = join(evidence, name);
      if (recursive) mkdirSync(destination);
      cpSync(join(staging, name), destination, { recursive });
      return true;
    } catch { return false; }
  }
  const copied = copy("gate-run.json");
  let tier, verification = false;
  if (copied) {
    try {
      const record = json(evidence, "gate-run.json");
      if (record.head === head) {
        if (["none", "fast", "full"].includes(record.tier)) tier = record.tier;
        if (record.tier === "change" && record.schema === "scopesigma-gate-run/2" && record.base === base) {
          const host = env.GATE_HOST_ROLE || record.host || "unassigned";
          text(evidence, "gate-run.json", JSON.stringify({ ...record, host }, null, 2) + "\n");
          tier = "change";
        }
      }
    } catch { /* Reject unreadable evidence. */ }
  }
  if (tier === "full") {
    try {
      verification = json(staging, "verification-run.json").sourceRevision === head && copy("verification-run.json");
    } catch { /* The full gate can fail before producing a current manifest. */ }
    if (verification) copy("lanes", true);
  }
  if (tier === "fast") copy("unit-timings.json");
  if (tier === "change") verification = copy("lanes", true);
  if (worker) copy("shard.json");
  return { tier, verification };
}

function readResourceJournal(directory, oomKilled) {
  const read = file => {
    try {
      return readFileSync(join(directory, file), "utf8").split("\n").flatMap(line => {
        try { return [JSON.parse(line)]; } catch { return []; } // A killed writer can leave a partial final line.
      });
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  return { oomKilled, journal: read("resource-attempts.jsonl"), progress: read("resource-progress.jsonl") };
}

function interruptedCommands(journal) {
  const commands = new Map();
  for (const { event, data } of journal) {
    if (event === "start") commands.set(data.command, data);
    if (event === "finish") commands.delete(data.command);
  }
  return [...commands.values()];
}

function interruptedCounts(initial, journal) {
  if (!initial) return undefined;
  const counts = { ...initial };
  for (const { event, data } of journal) if (event === "start") {
    for (const kind of workerKinds) counts[kind] = Math.min(counts[kind], data.workers[kind]);
  }
  return counts;
}

function countJournalRetries(journal) {
  return journal.filter(row => row.event === "retry").length;
}

function archiveAttempt(evidence, count) {
  const archive = join(evidence, "attempts", String(count));
  mkdirSync(archive, { recursive: true });
  for (const file of ["gate-run.json", "verification-run.json", "lanes", "shard.json"]) {
    try { renameSync(join(evidence, file), join(archive, file)); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

async function main(flags) {
  if (!flags) {
    await warning("Usage: scripts/gate.sh --base <revision> [--full] [--shards] [--shard-plan <name>] [--plan] [--milestone m3|m4a|m4b|m5|m6|m7]");
    return 2;
  }
  const { base, milestone } = flags;
  if (!/^(m3|m4a|m4b|m5|m6|m7)$/.test(milestone)) throw new Error(`Unsupported verification milestone: ${milestone}`);
  const baseSha = await git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`], `Base '${base}' is not a commit.`);
  const head = await git(["rev-parse", "HEAD"]);
  await git(["merge-base", "--is-ancestor", baseSha, head], `Base ${baseSha} is not an ancestor of HEAD ${head}.`);

  // Keep the original Git path representation and C-locale sort order.
  const paths = await Promise.all([
    git(["diff", "--name-only", "--no-renames", `${baseSha}...${head}`]),
    git(["diff", "--name-only", "--no-renames", "HEAD"]),
    git(["ls-files", "--others", "--exclude-standard"]),
  ]);
  const changed = [...new Set(paths.join("\n").split(/\r?\n/).filter(Boolean))].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const dirty = String(Boolean(await git(["status", "--porcelain"])));
  const release = (await git(["tag", "--points-at", head, "--list", "v[0-9]*", "--sort=refname"])).split("\n")[0];
  const worker = Boolean(env.GATE_SHARD_WORKER);
  const releaseTag = (worker && env.GATE_SHARD_RELEASE_TAG) || release;
  const { tier: plannedTier } = selectGate(changed, json("config/gate", "gate-map.json"), {
    forceFull: flags.full === "1", releaseTag,
  });
  if (plannedTier === "full" && gateTimeoutMs !== fullGateTimeoutMs) {
    gateTimeoutMs = fullGateTimeoutMs;
    scheduleDeadline(started + gateTimeoutMs - performance.now());
  }

  if (!hasFormerNamePolicy(root)) {
    const [trackedBase, trackedHead] = await Promise.all([
      git(["ls-tree", "-r", "--name-only", baseSha, "--", formerNamePolicyPath],
        "Cannot check whether the former-names policy is tracked."),
      git(["ls-tree", "-r", "--name-only", head, "--", formerNamePolicyPath],
        "Cannot check whether the former-names policy is tracked."),
    ]);
    if (trackedBase || trackedHead) {
      throw new Error(`Former-names policy ${formerNamePolicyPath} is tracked in this repository but missing from the working tree.`);
    }
    await warning(`Skipping former-names check: ${formerNamePolicyPath} is absent (expected in a public snapshot).`);
  } else {
    const paths = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      "Cannot list repository files for the former-names check.");
    const findings = formerNameFindings(root, paths.split("\0").filter(Boolean));
    if (findings.length) throw new Error(`Former-names check failed:\n${findings.join("\n")}`);
  }

  // The supervisor uses the same budgets when waiting for a cancelled worker.
  const limits = await measure("cleanup configuration", () => run("python3", ["-I", "config/gate/cleanup-budget.py"], { env, signal, capture: true }));
  if (limits.code) throw new Error(limits.stderr.trim().replace(/^Error: /, "") || "Cannot read the gate cleanup budget.");
  const [cleanup, boundedReap, term, , remove, , , loggerDrain, shardReap, supervisorCancel] = limits.stdout.trim().split(" ").map(value => Number(value) * 1000);

  for (const name of ["COMPOSE_PROJECT_NAME", "COMPOSE_FILE", "COMPOSE_PROFILES", "SCOPESIGMA_PORT", "SCOPESIGMA_UID",
    "SCOPESIGMA_GID", "SCOPESIGMA_OPERATIONS_IMAGE", "SCOPESIGMA_ISOLATED_OWNER_TOKEN", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"]) {
    if (env[name] !== undefined) throw new Error(`Unset the inherited ${name} before running the gate (docs/operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md).`);
  }
  const envFile = join(root, ".env");
  const dotenv = lstatSync(envFile, { throwIfNoEntry: false })?.isFile() && readFileSync(envFile, "utf8").split(/\r?\n/);
  if (!dotenv || !dotenv.includes("# scopesigma-isolated-dev-env")) {
    throw new Error("No isolated-environment .env here; run scripts/isolated-dev-env.sh init in the task worktree.");
  }
  const check = await measure("isolated environment", () => run("bash", ["scripts/isolated-dev-env.sh", "check"], { env, signal, capture: true }));
  if (check.code) {
    if (!signal.aborted) await warning(check.stderr.trim());
    throw new Error("scripts/isolated-dev-env.sh check failed; refusing to run the gate.");
  }
  const project = dotenv.filter(line => line.startsWith("COMPOSE_PROJECT_NAME=")).map(line => line.slice(21)).join("\n");
  if (!/^scopesigma-dev-[a-z0-9-]+$/.test(project)) throw new Error(`Refusing Compose project '${project}'; isolated projects start with scopesigma-dev-.`);

  const metadata = { head, base: baseSha, sourceRevision: head, sourceDirty: dirty };
  Object.assign(env, {
    GATE_BASE: baseSha, GATE_HEAD: head, GATE_CHANGED_PATHS: changed.join("\n"),
    GATE_FORCE_FULL: flags.full ?? "", GATE_PLAN_ONLY: flags.plan ?? "",
    GATE_RELEASE_TAG: releaseTag,
    SOURCE_REVISION: head, SOURCE_DIRTY: dirty, SOURCE_COMMITTED_AT: await git(["show", "-s", "--format=%cI", "HEAD"]),
    VERIFICATION_MILESTONE: milestone, GATE_HOST_ARCH: process.arch,
  });

  const measuring = env.GATE_MEASURE_WORKERS === "1";
  if (measuring && (plannedTier !== "full" || flags.shards || flags.plan || !flags.full)) {
    throw new Error("Worker calibration requires an unsharded --full run.");
  }
  delete env.GATE_WORKER_CEILINGS;
  delete env.GATE_RETRY_LIMIT;
  const localProfile = profilePath(env);
  const hostProfile = plannedTier === "none" ? { schema: 1 } : readProfile(localProfile, root);
  env.GATE_PROFILE_JSON = JSON.stringify(hostProfile);
  delete env.GATE_HOST_ROLE;
  if (hostProfile.hostRole) env.GATE_HOST_ROLE = hostProfile.hostRole;
  else if (plannedTier === "change") await warning("Gate host role is missing from the host profile. Recorded lane timings will not be compared.");
  const backend = new DockerGate(root, project, env, { cleanup, term, remove }, measure);
  env.GATE_BACKEND = backend.name;
  if (!worker && env.GATE_LANES) throw new Error("GATE_LANES is for internal shard workers only; use --shards.");

  const defaultEvidence = `reports/private/gate/${head.slice(0, 12)}-${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;
  const recordTimings = (evidence, timedOut) => {
    const report = {
      durationMs: Math.round(performance.now() - started), fullGateBaselineMs, gateTimeoutMs,
      timedOut, ...(remoteQueueMs === undefined ? {} : { remoteQueueMs }), steps,
    };
    try {
      text(evidence, "gate-timings.json", JSON.stringify(report, null, 2) + "\n");
    } catch (error) {
      return warning(`WARNING: could not write gate timings: ${error.message}`);
    }
    const slow = steps.filter(step => step.flagged);
    if (slow.length) return warning(`Gate timing advisory: ${slow.map(step => `${step.step} (${step.durationMs} ms)`).join(", ")}. See ${evidence}/gate-timings.json.`);
  };
  async function selectShardTier() {
    const plan = flags["shard-plan"];
    const plans = json("config/gate", "shards.json");
    if (!Object.hasOwn(plans, plan)) throw new Error(`Unknown shard plan: ${plan}`);
    await display(`Shard plan (${plan}): ${JSON.stringify(plans[plan])}\n`);
    const selection = await backend.plan(signal, true);
    if (selection.stdout && !signal.aborted) await display(selection.stdout);
    if (selection.stderr && !signal.aborted) await warning(selection.stderr.trimEnd());
    return selection;
  }
  if (flags.plan) {
    const prepared = await backend.prepare(project, signal);
    if (prepared) return prepared;
    return (flags.shards ? await selectShardTier() : await backend.plan(signal, false)).code;
  }

  const evidence = env.GATE_EVIDENCE || defaultEvidence;
  const token = initEvidence(evidence, worker);
  let sharded = false;
  let logger, result, code, tier, verification, stdoutFailed, timedOut;
  let queueStarted, remoteQueueMs;
  const diagnostics = [];
  const drain = loggerDrain + boundedReap;
  // The peer waits at most two hours in flock. Keep the deadline armed even
  // if the transport never reports leaving that queue.
  const remoteLockWaitMs = 2 * 60 * 60_000;
  let deadlineAt = started + gateTimeoutMs;
  function finishQueue() {
    remoteQueueMs = Math.min(remoteLockWaitMs, Math.round(performance.now() - queueStarted));
    queueStarted = undefined;
  }
  function shardQueueControl(messages) {
    for (const message of messages) {
      if (deadline.signal.aborted) return;
      if (message === "Q" && queueStarted === undefined && remoteQueueMs === undefined) {
        queueStarted = performance.now();
        scheduleDeadline(deadlineAt + remoteLockWaitMs - queueStarted);
      } else if (message === "R" && queueStarted !== undefined) {
        finishQueue();
        deadlineAt += remoteQueueMs;
        scheduleDeadline(deadlineAt - performance.now());
      }
    }
  }
  try {
    logger = gateLog(evidence, loggerDrain);
    // A fresh Compose process has its own evidence. Retry quality setup here too,
    // so a build killed before Vitest starts consumes the same downscale budget.
    let preparationMs = 0;
    result = await measure("verification", async () => {
      const wholeAttempts = [];
      const readRecord = () => { try { return json(evidence, "gate-run.json"); } catch { return {}; } };
      let firstWorkers, budget = maxDownscales, prepared = false, shardSelected = false;
      for (let count = 1; ; count++) {
        env.GATE_RETRY_LIMIT = String(budget);
        let exit = 0, setup, observation = {};
        if (!prepared) {
          const setupStarted = performance.now();
          setup = await observeMemory(() => backend.prepare(project, signal, logger.output));
          preparationMs += performance.now() - setupStarted;
          exit = setup.result;
          prepared = exit === 0;
        }
        if (!exit && flags.shards && !shardSelected && !signal.aborted) {
          const planStarted = performance.now();
          const selection = await selectShardTier();
          preparationMs += performance.now() - planStarted;
          exit = selection.code;
          if (!exit && !signal.aborted) {
            shardSelected = true;
            sharded = /^Gate tier: FULL /m.test(selection.stdout);
            if (sharded && dirty === "true") throw new Error("Sharded verification requires a clean committed tree.");
            if (!sharded) await display("Sharding applies only to the full tier; using the normal unsharded path.\n");
          }
        }
        const canExecute = !exit && !signal.aborted;
        if (canExecute && sharded) {
          tier = "full";
          const { code } = await run("python3", ["scripts/dev/gate-shards.py", "--base", baseSha, "--evidence", evidence,
            "--milestone", milestone, "--shard-plan", flags["shard-plan"]], {
            env: { ...env, GATE_CLEANUP_TIMEOUT: String(cleanup / 1000), GATE_SHARD_FORCE_FULL: env.GATE_FORCE_FULL, GATE_SHARD_QUEUE_FD: "3" },
            signal, output: logger.output, outputSignal: operatorSignal, drain, reap: shardReap, control: shardQueueControl,
            cancel: async ({ terminate, completed }) => {
              terminate("SIGTERM", true); // Let the supervisor cancel its own local and remote workers first.
              await Promise.race([completed, delay(supervisorCancel, undefined, { ref: false })]);
            },
          }).finally(() => { if (queueStarted !== undefined) finishQueue(); });
          if (wholeAttempts.length) {
            const record = readRecord();
            record.resources = { ...record.resources, wholeAttempts };
            text(evidence, "gate-run.json", JSON.stringify(record, null, 2) + "\n");
          }
          return code;
        }
        if (canExecute) {
          exit = await backend.execute(signal, logger.output, drain, (staging, oomKilled) => {
            ({ tier, verification } = collect(staging, evidence, metadata, worker));
            observation = readResourceJournal(staging, oomKilled);
          }, () => deadline.signal.aborted && !operatorSignal.aborted);
        } else if (signal.aborted) {
          exit ||= signalExit(signal.reason);
        }
        const { journal = [], progress = [], oomKilled } = observation;
        const record = tier ? readRecord() : {};
        const initial = journal.find(row => row.event === "initial")?.data ?? record.resources?.initial ??
          (progress[0] ? sizeWorkers(progress[0], hostProfile, {}, env.GATE_LOWEST_WORKERS === "1").workers : undefined);
        const timedOut = deadline.signal.aborted;
        const pressured = resourcePressure(progress);
        const oomKills = Math.max(oomKilled ? 1 : 0, oomKillDelta(progress[0], progress.at(-1)));
        const setupFailed = !prepared;
        let resource;
        if (setupFailed && exit === 137 && !signal.aborted && plannedTier !== "none") {
          resource = "quality setup exit 137";
        } else if (canExecute) {
          resource = record.result === "RUNNER_ERROR" ? record.resources?.resource : classifyResourceFailure({
            code: timedOut && exit === 0 ? 124 : exit, timedOut, pressured, oomKills,
            assertionFailed: record.resources?.testFailure || journal.some(row => row.event === "assertion" ||
              (row.event === "finish" && row.data.code && !row.data.resource && !row.data.cancelled)),
          });
        }
        const measurements = journal.filter(row => row.event === "measurement").map(row => row.data);
        const finished = journal.filter(row => row.event === "finish").map(row => row.data);
        if (initial || resource || wholeAttempts.length) {
          firstWorkers ??= initial;
          wholeAttempts.push({
            exitCode: exit, workers: initial ?? null, pureWorkers: initial ? pureUnitWorkers(initial.serial) : null,
            resource, pressured, timedOut,
            peakBytes: setupFailed ? setup.peakBytes
              : Math.max(0, ...progress.map(row => row.currentBytes ?? 0), ...finished.map(row => row.peakBytes ?? 0)) || null,
            oomKills,
            ...(setupFailed ? {
              phase: "quality setup", memoryScope: "wrapper cgroup",
              workerCeilings: env.GATE_WORKER_CEILINGS ? JSON.parse(env.GATE_WORKER_CEILINGS) : null,
            } : {}),
            ...(exit === 137 || oomKilled ? {
              kernelOomKills: setupFailed ? kernelOomKillDelta(setup.before, setup.after) : kernelOomKillDelta(progress[0], progress.at(-1)),
            } : {}),
            commands: finished, interruptedCommands: interruptedCommands(journal),
          });
        }
        const used = record.resources?.retries ?? countJournalRetries(journal);
        budget = Math.max(0, budget - used);
        const workers = record.resources?.workers ?? interruptedCounts(initial, journal);
        const retryWhole = resource && (!record.resources || record.resources.retryWhole);
        const next = retryWhole && budget ? workers ? downscale(workers, record.resources?.retryKinds) :
          { browser: 1, serial: 1, database: 1 } : undefined;
        if (next && !operatorSignal.aborted && !measuring && env.GATE_LOWEST_WORKERS !== "1") {
          budget--;
          await display(`RUNNER_ERROR: resource (${resource}); re-running gate with ${JSON.stringify(next)}\n`);
          if (!setupFailed) archiveAttempt(evidence, count);
          tier = undefined;
          verification = false;
          env.GATE_WORKER_CEILINGS = JSON.stringify(next);
          if (!workers) env.GATE_LOWEST_WORKERS = "1";
          if (timedOut) {
            deadline = new AbortController();
            signal = AbortSignal.any([operatorSignal, deadline.signal]);
          }
          scheduleDeadline(gateTimeoutMs);
          continue;
        }
        if (wholeAttempts.length) {
          if (!tier && !resource && exit) {
            tier = plannedTier;
            Object.assign(record, metadata, {
              tier, schema: tier === "change" ? "scopesigma-gate-run/2" : "scopesigma-gate-run/1",
              result: "FAIL", error: `Quality setup or Compose exited with code ${exit}`,
            });
          }
          if (resource) {
            tier ??= plannedTier;
            Object.assign(record, metadata, {
              tier, schema: tier === "change" ? "scopesigma-gate-run/2" : "scopesigma-gate-run/1",
              result: "RUNNER_ERROR", error: `RUNNER_ERROR: resource (${resource})`,
            });
            await display(`${record.error}\n`);
          }
          const downscaled = exit === 0 && record.result === "PASS" && workers && firstWorkers
            ? workerKinds.filter(kind => workers[kind] < firstWorkers[kind]).map(kind => `${kind} ${firstWorkers[kind]}→${workers[kind]}`)
            : [];
          if (downscaled.length) {
            record.downscaled = downscaled.join(", ");
            await display(`${tier} PASS · downscaled ${record.downscaled}\n`);
            if (!measuring) {
              try { writeProfile(localProfile, root, profile => ({ ...profile, suggestion: { tier, workers } })); }
              catch (error) { await warning(`Could not save a gate worker suggestion: ${error.message}`); }
            }
          }
          Object.assign(record, { resources: {
            ...record.resources, initial: firstWorkers ?? null, workers: workers ?? null,
            pureWorkers: workers ? pureUnitWorkers(workers.serial) : null, resource, wholeAttempts,
            measuring, measurements: [...measurements, ...finished.filter(row => row.kind === "browser" && row.code === 0)],
          } });
          if (tier) text(evidence, "gate-run.json", JSON.stringify(record, null, 2) + "\n");
        }
        return resource ? resourceExitCode : exit === resourceExitCode ? 1 : exit;
      }
    }, () => preparationMs + (remoteQueueMs ?? 0));
  } catch (error) {
    result ||= 1;
    diagnostics.push(`Error: ${error.message}`);
  } finally {
    stopDeadline();
    timedOut = deadline.signal.aborted || (sharded && result === 124);
    code = timedOut && result !== resourceExitCode ? 124 : result ?? 1;
    try {
      const log = await logger?.finish();
      stdoutFailed = log?.stdoutFailed;
      if (stdoutFailed || log?.error) code ||= 1;
      if (log?.error) diagnostics.push(`gate.log: ${log.error.message}`);
    } catch (error) {
      code ||= 1;
      diagnostics.push(`gate.log: ${error.message}`);
    }
    // An interrupted unsharded run deliberately leaves pending evidence.
    // Shard workers leave their own marker and the supervisor posts the result.
    await recordTimings(evidence, timedOut);
    if (!sharded && operatorSignal.aborted && !timedOut) {
      code = signalExit(signal.reason);
    } else {
      let mode;
      if (timedOut) {
        mode = "deadline";
        tier ??= plannedTier;
      } else if (sharded) {
        if (signal.aborted) code = 1;
        mode = signal.aborted ? "shard-interrupted" : result === 0 && code ? "shard-log" : "shard";
      } else {
        mode = !tier || (["full", "change"].includes(tier) && !code && !verification) ? "collection" : "compose";
        if (!worker && mode === "collection") code ||= 1;
      }
      try {
        if (code || sharded) code = reconcile(evidence, code, mode, metadata, tier, sharded);
        if (sharded || !worker) code = await finalize(evidence, token, code, metadata, tier, sharded);
      } catch (error) {
        if (sharded) diagnostics.push(`WARNING: scopesigma/gate status NOT posted for ${head}`);
        diagnostics.push(`WARNING: could not finalize gate record in ${evidence}: ${error.message}`);
        code ||= 1;
      }
    }
  }
  if (!operatorSignal.aborted) {
    if (timedOut) diagnostics.unshift(timeoutMessage());
    if (diagnostics.length) await warning(diagnostics.join("\n"));
    if (sharded || !worker) await display(`Evidence: ${evidence}\n`, stdoutFailed ? 2 : 1);
  }
  return code;
}

const started = performance.now();
let timer;
const stopDeadline = () => clearTimeout(timer);
function scheduleDeadline(remaining) {
  stopDeadline();
  timer = setTimeout(() => deadline.abort("SIGTERM"), Math.max(1, remaining));
  timer.unref();
}
// Use the shorter budget until classification proves this is a full run.
const flags = parse(process.argv.slice(2));
if (flags?.full === "1") gateTimeoutMs = fullGateTimeoutMs;
scheduleDeadline(gateTimeoutMs);
try {
  process.exitCode = await main(flags);
  if (deadline.signal.aborted && process.exitCode !== resourceExitCode) process.exitCode = 124;
} catch (error) {
  if (deadline.signal.aborted) {
    await warning(timeoutMessage());
    process.exitCode = 124;
  } else if (operatorSignal.aborted) process.exitCode = signalExit(operatorSignal.reason);
  else {
    await warning(`Error: ${error.message}`);
    process.exitCode = operatorSignal.aborted ? signalExit(operatorSignal.reason) : 1;
  }
} finally {
  stopDeadline();
}
