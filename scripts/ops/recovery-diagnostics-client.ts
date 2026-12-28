import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { DiagnosticsRequest, DiagnosticsResult } from "./recovery-diagnostics";

const workerDirectory = () => path.resolve(".recovery-worker");

/**
 * Where the TypeScript sources are present (development, tests, operations image),
 * refuse a worker compiled from different sources. A packaged runtime ships only
 * the artifact, so none of the recorded sources exist and there is nothing to compare.
 */
// The source paths are data, not runtime dependencies: the ignore comments keep Next's
// output tracing from copying the whole project into the standalone runtime.
export async function assertRecoveryWorkerCurrent(root = path.resolve(/*turbopackIgnore: true*/ ".")): Promise<void> {
  const manifest = await readFile(path.join(workerDirectory(), "sources.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new Error("The recovery diagnostics worker is missing. Run pnpm recovery:build-worker, then retry the backup.");
    throw error;
  });
  const recorded = JSON.parse(manifest) as { files: string[]; sha256: string };
  const hash = createHash("sha256"); let present = 0;
  for (const file of recorded.files) {
    const content = await readFile(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ root, file)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined; throw error;
    });
    if (content) present += 1;
    hash.update(`${file}\0${content ? createHash("sha256").update(content).digest("hex") : "missing"}\n`);
  }
  if (present && hash.digest("hex") !== recorded.sha256) {
    throw new Error("The recovery diagnostics worker was built from different sources. Run pnpm recovery:build-worker, then retry the backup.");
  }
}

/** A capture owns one worker and one pending request, always terminated in finally. */
export class RecoveryDiagnosticsClient {
  private readonly worker: Worker;
  private failure: Error | undefined;
  private pending: { resolve: (result: DiagnosticsResult) => void; reject: (error: Error) => void } | undefined;
  private closed = false;
  private readonly abort = () => {
    this.fail(new Error("Recovery diagnostics cancelled because the backup snapshot session was lost."));
    void this.worker.terminate();
  };

  constructor(private readonly signal?: AbortSignal) {
    signal?.throwIfAborted();
    this.worker = new Worker(path.join(workerDirectory(), "scripts/ops/recovery-diagnostics-worker.js"), { execArgv: [] });
    this.worker.on("error", error => this.fail(error));
    this.worker.on("messageerror", () => this.fail(new Error("Recovery diagnostics worker returned an unreadable response.")));
    this.worker.on("exit", code => { if (!this.closed) this.fail(new Error(`Recovery diagnostics worker exited before completion (exit ${code}).`)); });
    this.worker.on("message", (message: { result?: DiagnosticsResult; error?: Error }) => {
      if (message.error) this.fail(message.error);
      else if (message.result) this.pending?.resolve(message.result);
      else this.fail(new Error("Recovery diagnostics worker returned an invalid response."));
    });
    signal?.addEventListener("abort", this.abort, { once: true });
  }

  private fail(error: Error) {
    this.failure ??= error;
    this.pending?.reject(this.failure);
  }

  async capture(request: DiagnosticsRequest): Promise<DiagnosticsResult> {
    if (this.failure) throw this.failure;
    if (this.closed || this.pending) throw new Error("Recovery diagnostics worker is closed or busy.");
    const timeout = setTimeout(() => {
      this.fail(new Error("Recovery diagnostics exceeded the 120 second time limit."));
      void this.worker.terminate();
    }, 120_000);
    try {
      return await new Promise<DiagnosticsResult>((resolve, reject) => {
        this.pending = { resolve, reject };
        this.worker.postMessage(request);
      });
    } finally { clearTimeout(timeout); this.pending = undefined; }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.signal?.removeEventListener("abort", this.abort);
    this.fail(new Error("Recovery diagnostics worker was closed."));
    await this.worker.terminate();
  }
}
