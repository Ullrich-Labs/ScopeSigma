import { readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { dirname, join } from "node:path";

export const workerKinds = ["browser", "serial", "database"];
export const resourceExitCode = 75;
export const maxDownscales = 3;
const MiB = 1024 ** 2;
const defaults = { reserveMiB: 6144, workerMiB: { browser: 1792, serial: 1024, database: 1536 } };

function readText(file) {
  try { return readFileSync(file, "utf8"); }
  catch (error) {
    if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ENODEV"].includes(error.code)) throw error;
    return undefined;
  }
}

const bytes = value => /^\d+$/.test(value ?? "") && Number.isSafeInteger(Number(value)) ? Number(value) : null;
const limit = value => bytes(value) || Infinity;

export function probeResources(read = readText, affinity = availableParallelism(), vmMemory = totalmem()) {
  const memberships = (read("/proc/self/cgroup") ?? "").trim().split("\n").map(line => line.split(":"));
  function paths(controller) {
    const unified = memberships.find(([id]) => id === "0");
    const membership = unified ?? memberships.find(([, controllers]) => controllers?.split(",").includes(controller));
    const root = unified ? "/sys/fs/cgroup" : join("/sys/fs/cgroup", controller);
    const result = [];
    for (let path = join(root, membership?.[2] ?? "/"); path.startsWith(root + "/"); path = dirname(path)) result.push(path);
    return [...result, root];
  }
  const memory = paths("memory");
  const cpu = paths("cpu");
  const find = (paths, file) => paths.map(path => read(join(path, file))?.trim()).find(value => value !== undefined);
  const cpus = cpu.reduce((available, path) => {
    const [quota, period] = (read(join(path, "cpu.max")) ??
      [read(join(path, "cpu.cfs_quota_us")), read(join(path, "cpu.cfs_period_us"))].join(" ")).trim().split(/\s+/);
    return Number(quota) > 0 && Number(period) > 0 ? Math.min(available, Math.max(1, Math.floor(quota / period))) : available;
  }, affinity);
  const limitBytes = Math.min(vmMemory, ...memory.map(path => limit(read(join(path, "memory.max"))?.trim())),
    ...memory.map(path => limit(read(join(path, "memory.limit_in_bytes"))?.trim())));
  const currentBytes = bytes(find(memory, "memory.current") ?? find(memory, "memory.usage_in_bytes"));
  const combined = bytes(find(memory, "memory.memsw.usage_in_bytes"));
  const swapBytes = bytes(find(memory, "memory.swap.current")) ?? (combined !== null && currentBytes !== null ? Math.max(0, combined - currentBytes) : null);
  const oomKills = bytes((read(join(memory[0], "memory.events")) ?? read(join(memory[0], "memory.oom_control")))?.match(/^oom_kill (\d+)$/m)?.[1]);
  const kernelOomKills = bytes(read("/proc/vmstat")?.match(/^oom_kill (\d+)$/m)?.[1]);
  const pressure = (paths, file) => bytes((find(paths, file) ?? read(`/proc/pressure/${file.split(".")[0]}`))?.match(/^some .*\btotal=(\d+)$/m)?.[1]);
  return { cpus, limitBytes, currentBytes, oomKills, kernelOomKills, swapBytes, memoryStallUs: pressure(memory, "memory.pressure"), cpuStallUs: pressure(cpu, "cpu.pressure") };
}

function counterDelta(before, after) {
  return before == null || after == null ? 0 : Math.max(0, after - before);
}

export function oomKillDelta(before, after) {
  return counterDelta(before?.oomKills, after?.oomKills);
}

export function kernelOomKillDelta(before, after) {
  return counterDelta(before?.kernelOomKills, after?.kernelOomKills);
}

export function resourcePressure(progress) {
  const latest = progress.at(-1);
  const baseline = latest && progress.find(row => latest.at - row.at <= 30_000);
  if (!baseline || latest.at - baseline.at < 8_000) return false;
  return (latest.swapBytes > baseline.swapBytes && latest.memoryStallUs - baseline.memoryStallUs > 0) ||
    (latest.cpuStallUs != null && baseline.cpuStallUs != null && latest.cpuStallUs - baseline.cpuStallUs >= (latest.at - baseline.at) * 500);
}

export function pureUnitWorkers(serialUnitGroups = 3) {
  return Math.min(3, serialUnitGroups);
}

export function sizeWorkers({ cpus, limitBytes }, profile = {}, overrides = {}, lowest = false, preferOverlap = false) {
  const reserveMiB = profile.reserveMiB ?? defaults.reserveMiB;
  const workerMiB = { ...defaults.workerMiB, ...profile.workerMiB };
  const headroom = Math.max(0, Math.floor(limitBytes / MiB) - reserveMiB);
  const cpuBudget = { browser: Math.floor(cpus * 0.75), serial: Math.floor((cpus + 2) / 4), database: Math.floor((cpus + 2) / 4) };
  const workers = Object.fromEntries(workerKinds.map(kind => [kind, lowest ? 1 : Math.max(1, Math.min(
    overrides[kind] ?? profile.overrides?.[kind] ?? cpuBudget[kind],
    profile.caps?.[kind] ?? Infinity, cpus, Math.floor(headroom / workerMiB[kind]),
  ))]));
  if (preferOverlap && !lowest && (overrides.browser ?? profile.overrides?.browser) === undefined) {
    // Change-tier latency benefits from overlapping static/build and unit
    // work. Use the highest browser count that can share the unit budget.
    const unitCpus = Math.max(workers.serial, workers.database, 3);
    const unitMiB = Math.max(workers.serial * workerMiB.serial, workers.database * workerMiB.database, 3072);
    const browserWithOverlap = Math.min(workers.browser, cpus - unitCpus, Math.floor((headroom - unitMiB) / workerMiB.browser));
    if (browserWithOverlap >= 1) workers.browser = browserWithOverlap;
  }
  return { workers, ...workerOverlap(workers, cpus, headroom, workerMiB, lowest), reserveMiB, workerMiB, headroom };
}

export function workerOverlap(workers, cpus, headroom, workerMiB, lowest = false) {
  const { browser, serial, database } = workers;
  const browserMiB = browser * workerMiB.browser;
  const unitMiB = Math.max(serial * workerMiB.serial, database * workerMiB.database, 3072);
  const unitCpus = Math.max(serial, database, 3);
  const overlap = !lowest && browser + unitCpus <= cpus && browserMiB + unitMiB <= headroom;
  const remainingCpus = cpus - (overlap ? browser : 0);
  const remainingMiB = headroom - (overlap ? browserMiB : 0);
  // Reserve two CPU slots and 2 GiB for the dedicated recovery clusters.
  const overlapRecovery = !lowest && unitCpus + 2 <= remainingCpus && unitMiB + 2048 <= remainingMiB;
  // The grouped runner uses one serial slot for the pure/clone phases and may
  // fill the other slots with dedicated serial jobs.
  const extraSerial = serial - 1;
  const overlapDbWithSerial = !lowest && extraSerial > 0 &&
    unitCpus + extraSerial + (overlapRecovery ? 2 : 0) <= remainingCpus &&
    unitMiB + extraSerial * workerMiB.serial + (overlapRecovery ? 2048 : 0) <= remainingMiB;
  return { overlap, overlapRecovery, overlapDbWithSerial };
}

const assertion = /\[gate failure\] Vitest reported a failing test|\b(?:AssertionError|JestAssertionError)\b|Error: expect\([^\n]*\)\.[\w.]+\(|\bexpected .+ to (?:be|equal|have|contain|match)\b/i;
export const hasAssertionFailure = output => assertion.test(output);
export const databaseResource = /SQLSTATE\s*(?:53200|53300)\b|(?:code|sqlstate)\s*[:=]\s*['"]?(?:53200|53300)\b|PostgreSQL connection limit|remaining connection slots are reserved|sorry, too many clients already|too many connections for (?:role|database)|(?:error|fatal): out of memory/i;

export function classifyResourceFailure({ code, signal, oomKills = 0, output = "", assertionFailed, timedOut, pressured }) {
  if (code === 0 || assertionFailed || hasAssertionFailure(output)) return undefined;
  if (code === 137 || signal === "SIGKILL" || /\b(?:terminated by\s+|signal\s*[:=]?\s*)SIGKILL\b|\b(?:exit(?:ed with)? code|ELIFECYCLE[^\n]*exit code) 137\b/i.test(output)) {
    return signal === "SIGKILL" ? "SIGKILL" : code === 137 ? "exit 137" : "worker killed (SIGKILL/137)";
  }
  const workerResource = /\[gate worker resource\] (?:serial|database): ([^\n]+)/.exec(output);
  if (workerResource) return workerResource[1];
  if (/\btarget crashed\b/i.test(output)) return "browser target crashed";
  if (databaseResource.test(output)) return "PostgreSQL resource limit";
  if (oomKills > 0) return "cgroup OOM kill";
  if (timedOut && pressured) return "deadline under swap or CPU pressure";
}

export function downscale(workers, kind) {
  const kinds = Array.isArray(kind) ? kind : kind ? [kind] : workerKinds;
  if (!kinds.some(key => workers[key] > 1)) return undefined;
  return Object.fromEntries(workerKinds.map(key => [key, kinds.includes(key) ? Math.max(1, workers[key] - 1) : workers[key]]));
}

export async function observeMemory(run, sample = probeResources) {
  const before = sample();
  let peakBytes = before.currentBytes ?? null;
  const observe = () => {
    const measurement = sample();
    if (measurement.currentBytes != null) peakBytes = Math.max(peakBytes ?? 0, measurement.currentBytes);
    return measurement;
  };
  const timer = setInterval(observe, 250);
  timer.unref();
  try {
    const result = await run();
    const after = observe();
    return { result, before, after, peakBytes };
  } finally { clearInterval(timer); }
}

export async function runResourceAttempts(initial, run, { attempts, sample = probeResources, limit = maxDownscales, claimRetry = () => true, record = () => {} }) {
  let workers = initial;
  for (let retries = 0; ; retries++) {
    const { result, before, after, peakBytes } = await observeMemory(() => run(workers), sample);
    const killed = result.code === 137 || result.signal === "SIGKILL";
    const oomKills = result.oomKills ?? (result.kind || killed ? oomKillDelta(before, after) : 0);
    const resource = result.cancelled ? undefined : classifyResourceFailure({ ...result, oomKills });
    const kernelOomKills = killed ? kernelOomKillDelta(before, after) : undefined;
    const attempt = { ...result, workers, pureWorkers: pureUnitWorkers(workers.serial),
      startBytes: before.currentBytes ?? null, peakBytes, oomKills, kernelOomKills, resource };
    delete attempt.output;
    attempts.push(attempt);
    record(attempt);
    const next = resource && !result.retryWhole && retries < limit ? downscale(workers, result.kind) : undefined;
    if (!next || !claimRetry()) return { ...result, resource, workers };
    workers = next;
  }
}
