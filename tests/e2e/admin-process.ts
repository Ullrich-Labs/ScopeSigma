import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/** A slow/unresponsive probe must not consume the entire browser test deadline. */
export async function waitForAdminHealth(child: ChildProcess, base: string, timeoutMs = 60_000, probeMs = 1000) {
  const deadline = performance.now() + timeoutMs;
  // Failed spawn has no pid and emits its real ENOENT/EACCES error asynchronously.
  // once rejects with that error before any health request can accept another server.
  if (child.pid === undefined && !exited(child)) await once(child, "spawn", { signal: AbortSignal.timeout(timeoutMs) });
  while (performance.now() < deadline) {
    if (exited(child) || child.pid === undefined) throw new Error("Admin verification server exited before health was ready.");
    try {
      const response = await fetch(`${base}/api/health`, {
        signal: AbortSignal.timeout(Math.max(1, Math.ceil(Math.min(probeMs, deadline - performance.now())))),
        headers: { Connection: "close" },
      });
      await response.arrayBuffer();
      if (response.ok && !exited(child)) return;
    } catch { /* Not listening yet, or a bounded probe failed. */ }
    await delay(Math.min(100, Math.max(0, deadline - performance.now())));
  }
  throw new Error("Admin verification server did not become healthy within its startup deadline.");
}

/** Reap the exact child, including on failure; forced cleanup remains a test failure. */
export async function stopAdminProcess(child: ChildProcess, graceMs = 5000) {
  if (exited(child) || child.pid === undefined) return;
  let timer: NodeJS.Timeout | undefined;
  let forceTimer: NodeJS.Timeout | undefined;
  let onExit: () => void = () => undefined;
  const stopped = new Promise<void>(resolve => { onExit = resolve; child.once("exit", onExit); });
  try {
    // Subscribe before signalling, so even an immediate exit cannot be missed.
    child.kill("SIGTERM");
    const graceful = await Promise.race([
      stopped.then(() => true),
      new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), graceMs); }),
    ]);
    if (graceful) return;
    child.kill("SIGKILL");
    await Promise.race([
      stopped,
      new Promise<never>((_resolve, reject) => { forceTimer = setTimeout(() => reject(new Error("Admin verification server did not exit after SIGKILL.")), 1000); }),
    ]);
    throw new Error("Admin verification server required SIGKILL after its shutdown deadline.");
  } finally {
    clearTimeout(timer); clearTimeout(forceTimer);
    child.removeListener("exit", onExit);
  }
}
