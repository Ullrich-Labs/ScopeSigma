import { once } from "node:events";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";
import { item, snapshot } from "@/domain/delta/comparison-fixtures";
import { RecoveryDiagnostics, type DiagnosticsResult } from "../../scripts/ops/recovery-diagnostics";

it("runs the packaged worker outside the source tree without source node_modules or loaders", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "scopesigma-worker-package-"));
  let worker: Worker | undefined;
  try {
    const artifact = path.join(directory, "worker");
    await cp(path.resolve(".recovery-worker"), artifact, { recursive: true });
    const request = { projectId: "project", snapshot: snapshot("A", [item("root", null), item("work", "root", "5")]), onlyBaseline: true };
    const expected = new RecoveryDiagnostics().capture(structuredClone(request));
    worker = new Worker(path.join(artifact, "scripts/ops/recovery-diagnostics-worker.js"), {
      execArgv: [], env: { ...process.env, NODE_PATH: "" },
    });
    const response = once(worker, "message", { signal: AbortSignal.timeout(5_000) });
    worker.postMessage(request);
    const [message]: [{ result?: DiagnosticsResult; error?: Error }] = await response as [{ result?: DiagnosticsResult; error?: Error }];
    if (message.error) throw message.error;
    expect(message.result).toEqual(expected);
    expect(message.result?.reports).toHaveLength(5);
  } finally { await worker?.terminate(); await rm(directory, { recursive: true, force: true }); }
});
