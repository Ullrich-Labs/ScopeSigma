import { afterEach, expect, it, vi } from "vitest";
import { DiagnosticPruning } from "./pruning";
afterEach(() => { vi.useRealTimers(); });
it("prunes once at startup and every ten minutes", async () => {
  vi.useFakeTimers();
  const run = vi.fn(async () => {}), pruning = new DiagnosticPruning(run);
  pruning.start(); pruning.start();
  expect(run).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(599999); expect(run).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1); expect(run).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(600000); expect(run).toHaveBeenCalledTimes(3);
});
it("prunes after successful flushes total 10000 rows and resets the count", async () => {
  const run = vi.fn(async () => {}), pruning = new DiagnosticPruning(run);
  pruning.inserted(9999); expect(run).not.toHaveBeenCalled();
  pruning.inserted(1); expect(run).toHaveBeenCalledTimes(1);
  await pruning.prune();
  pruning.inserted(9999); expect(run).toHaveBeenCalledTimes(1);
  pruning.inserted(1); expect(run).toHaveBeenCalledTimes(2);
});
it("never overlaps startup, timer, threshold or explicit pruning and retains concurrent inserts", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const run = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
  const pruning = new DiagnosticPruning(run);
  pruning.start();
  pruning.inserted(10000);
  await vi.advanceTimersByTimeAsync(600000);
  const pending = pruning.prune(); expect(run).toHaveBeenCalledTimes(1);
  release(); await pending;
  pruning.inserted(1); expect(run).toHaveBeenCalledTimes(2);
  release(); await pruning.prune();
});
it("retries after a failure without losing the inserted count or rejecting", async () => {
  const run = vi.fn(async () => { throw Error("unavailable"); });
  const pruning = new DiagnosticPruning(run);
  pruning.inserted(10000); await pruning.prune();
  pruning.inserted(1); await pruning.prune(); expect(run).toHaveBeenCalledTimes(2);
});
