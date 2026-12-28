import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyResourceFailure, probeResources, resourcePressure, runResourceAttempts, sizeWorkers } from "./gate-resources.mjs";

const GiB = 1024 ** 3;
const profile = { reserveMiB: 1024, workerMiB: { browser: 1024, serial: 512, database: 1024 } };
const size = (cpus, memoryGiB) => sizeWorkers({ cpus, limitBytes: memoryGiB * GiB }, profile);

test("sizes by the container's tighter CPU or memory limit and checks overlap", () => {
  assert.deepEqual(size(2, 32).workers, { browser: 1, serial: 1, database: 1 });
  assert.deepEqual(size(12, 3).workers, { browser: 2, serial: 3, database: 2 });
  assert.equal(size(12, 3).overlap, false);
  assert.equal(size(12, 32).overlap, true);
  const constrainedVm = { cpus: 8, limitBytes: Math.floor(12.6 * GiB) };
  assert.equal(sizeWorkers(constrainedVm).workers.browser, 3);
  const change = sizeWorkers(constrainedVm, {}, {}, false, true);
  assert.equal(change.workers.browser, 2);
  assert.equal(change.overlap, true);
  assert.deepEqual(sizeWorkers({ cpus: 12, limitBytes: 32 * GiB }, {
    ...profile, caps: { browser: 3, serial: 1 },
  }).workers, { browser: 3, serial: 1, database: 3 });
});

test("probes the tightest cgroup limit and throttled CPU quota", () => {
  const files = {
    "/proc/self/cgroup": "0::/outer/quality\n",
    "/sys/fs/cgroup/outer/quality/memory.max": "max",
    "/sys/fs/cgroup/outer/memory.max": String(4 * GiB),
    "/sys/fs/cgroup/outer/quality/memory.current": "1234",
    "/sys/fs/cgroup/outer/quality/memory.events": "oom 2\noom_kill 1\n",
    "/sys/fs/cgroup/outer/cpu.max": "250000 100000",
  };
  assert.deepEqual(probeResources(path => files[path], 16, 32 * GiB), {
    cpus: 2, limitBytes: 4 * GiB, currentBytes: 1234, oomKills: 1,
    kernelOomKills: null, swapBytes: null, memoryStallUs: null, cpuStallUs: null,
  });
});

test("reports only evidenced resource failures and lets assertions win", () => {
  for (const [evidence, reason] of [
    [{ code: 137 }, "exit 137"],
    [{ signal: "SIGKILL" }, "SIGKILL"],
    [{ oomKills: 1 }, "cgroup OOM kill"],
    [{ output: "Error: browserContext.newPage: Target crashed" }, "browser target crashed"],
    [{ output: "error: out of memory\ncode: '53200'" }, "PostgreSQL resource limit"],
    [{ output: "remaining connection slots are reserved" }, "PostgreSQL resource limit"],
    [{ timedOut: true, pressured: true }, "deadline under swap or CPU pressure"],
  ]) assert.equal(classifyResourceFailure({ code: 1, ...evidence }), reason);
  assert.equal(classifyResourceFailure({ code: 124, timedOut: true }), undefined);
  assert.equal(classifyResourceFailure({ code: 1, output: "Target crashed\nAssertionError: expected 1 to be 2" }), undefined);
  assert.equal(classifyResourceFailure({ code: 137, assertionFailed: true }), undefined);
});

test("retries only resource errors, by one worker, up to three times or the floor", async () => {
  const run = async (browser, fail, kind = "browser") => {
    const attempts = [];
    const result = await runResourceAttempts(
      { browser, serial: browser, database: browser },
      async workers => ({ code: fail(workers[kind]) ? 137 : 0, kind }),
      { attempts, sample: () => ({ currentBytes: 123, oomKills: 0 }) },
    );
    return [result.code, attempts.map(a => a.workers[kind]), attempts.map(a => a.peakBytes)];
  };
  assert.deepEqual(await run(5, n => n > 3), [0, [5, 4, 3], [123, 123, 123]]);
  assert.deepEqual(await run(6, () => true), [137, [6, 5, 4, 3], [123, 123, 123, 123]]);
  assert.deepEqual(await run(2, () => true, "serial"), [137, [2, 1], [123, 123]]);
  assert.deepEqual(await run(3, n => n > 1, "database"), [0, [3, 2, 1], [123, 123, 123]]);
  const attempts = [];
  const result = await runResourceAttempts(size(12, 32).workers, async () => ({
    code: 1, output: "AssertionError: expected 1 to be 2", kind: "browser",
  }), { attempts, sample: () => ({}) });
  assert.equal(result.resource, undefined);
  assert.equal(attempts.length, 1);
});


test("keeps an unrelated VM OOM kill from retrying a failed command", async () => {
  const attempts = [];
  let kernelOomKills = 2;
  const result = await runResourceAttempts(size(12, 32).workers, async () => {
    kernelOomKills++;
    return { code: 1 };
  }, { attempts, sample: () => ({ oomKills: 0, kernelOomKills }) });
  assert.equal(result.resource, undefined);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].oomKills, 0);
});

test("only attributes cgroup OOM counts to worker commands or killed processes", async () => {
  for (const [failure, resource] of [
    [{ code: 1 }, undefined],
    [{ code: 1, kind: "browser" }, "cgroup OOM kill"],
    [{ code: 137 }, "exit 137"],
    [{ code: 1, signal: "SIGKILL" }, "SIGKILL"],
  ]) {
    const attempts = [];
    let oomKills = 2;
    const result = await runResourceAttempts(size(12, 32).workers, async () => {
      oomKills++;
      return failure;
    }, { attempts, limit: 0, sample: () => ({ oomKills }) });
    assert.equal(result.resource, resource);
    assert.equal(attempts[0].oomKills, resource ? 1 : 0);
  }
});

test("records VM OOM evidence separately when the failed command was killed", async () => {
  const attempts = [];
  let kernelOomKills = 2;
  const result = await runResourceAttempts(size(12, 32).workers, async () => {
    kernelOomKills++;
    return { code: 137 };
  }, { attempts, limit: 0, sample: () => ({ oomKills: 0, kernelOomKills }) });
  assert.equal(result.resource, "exit 137");
  assert.equal(attempts[0].oomKills, 0);
  assert.equal(attempts[0].kernelOomKills, 1);
});

test("requires sustained CPU stalls or rising swap with memory stalls before blaming a deadline", () => {
  const quiet = { at: 0, cpuStallUs: 0, swapBytes: 0, memoryStallUs: 0 };
  assert.equal(resourcePressure([quiet, { ...quiet, at: 10_000, swapBytes: 1_000, memoryStallUs: 4_000 }]), true);
  assert.equal(resourcePressure([quiet, { ...quiet, at: 10_000, cpuStallUs: 7_000_000 }]), true);
  assert.equal(resourcePressure([quiet, { ...quiet, at: 2_000, cpuStallUs: 1_500_000 }]), false);
  assert.equal(resourcePressure([quiet, { ...quiet, at: 10_000, cpuStallUs: 500_000 }]), false);
});
