import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { comparisonMetrics, type BaselineSnapshot } from "@/contracts/baseline-delta";
import { item, snapshot } from "@/domain/delta/comparison-fixtures";
import { compareBaselines } from "@/domain/delta/compare-baselines";
import { renderBaselineReport } from "@/domain/delta/baseline-report";
import { canonicalJson, fingerprint } from "../../scripts/ops/recovery-canonical";
import { assertRecoveryWorkerCurrent, RecoveryDiagnosticsClient } from "../../scripts/ops/recovery-diagnostics-client";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// The pre-F14 algorithm, run synchronously on the uncloned DTO as an independent
// reference; only the changes array is copied because the old code sorted it in place.
function reference(current: BaselineSnapshot, previous?: BaselineSnapshot, onlyBaseline = false) {
  const sorted = { ...current, changes: [...current.changes] };
  sorted.changes.sort((a, b) => a.sequence - b.sequence || canonicalJson(a).localeCompare(canonicalJson(b)));
  const a = previous ?? sorted;
  return { baseline: { projectId: sorted.project.id, baselineId: sorted.baseline.id,
    snapshotSequence: sorted.baseline.snapshotSequence, sha256: fingerprint(sorted) },
    reports: previous || onlyBaseline ? comparisonMetrics.map(metric => {
      const comparison = compareBaselines(a, sorted, metric);
      if (!comparison.reconciled) throw new Error("Unreconciled reference fixture.");
      return { projectId: sorted.project.id, baselineAId: a.baseline.id, baselineBId: sorted.baseline.id, metric,
        comparisonSha256: fingerprint(comparison), reportSha256: createHash("sha256").update(renderBaselineReport(comparison)).digest("hex") };
    }) : [] };
}

const request = (value: BaselineSnapshot, onlyBaseline = false) => ({ projectId: value.project.id, snapshot: value, onlyBaseline });

describe("capture-scoped recovery diagnostics worker", () => {
  it("preserves V1 bytes for singleton, adjacent, reversed-change-order and cross-project snapshots", async () => {
    const client = new RecoveryDiagnosticsClient();
    const a = snapshot("A", [item("root", null), item("w", "root", "5")]);
    const b = snapshot("B", [item("root", null), item("w", "root", "7")]);
    b.changes = ["z", "a", "b"].map(id => ({ changeSetId: id, code: id, sequence: 2, reasonCode: "OTHER", internalReason: id,
      customerExplanation: null, sourceType: "SYSTEM", sourceReference: null, scopeItemId: "w", phaseId: null }));
    const other = structuredClone(a);
    other.project.id = other.baseline.projectId = "other-project";
    const original = structuredClone(b);
    try {
      expect(await client.capture(request(a))).toEqual(reference(a));
      expect(await client.capture(request(b))).toEqual(reference(b, a));
      expect(b).toEqual(original); // Structured cloning cannot mutate the caller's DTO.
      expect(await client.capture(request(other, true))).toEqual(reference(other, undefined, true));
    } finally { await client.close(); }
    await expect(client.capture(request(a))).rejects.toThrow("closed");
  });

  it("propagates domain failures and rejects subsequent work", async () => {
    const client = new RecoveryDiagnosticsClient();
    const invalid = snapshot("A", [item("root", null), item("w", "root", "5")]);
    invalid.items[1]!.parentId = "missing";
    try {
      await expect(client.capture(request(invalid, true))).rejects.toThrow("ancestor-closed");
      await expect(client.capture(request(invalid, true))).rejects.toThrow("ancestor-closed");
    } finally { await client.close(); }
  });

  it("cancels pending CPU work when the snapshot session is lost", async () => {
    const controller = new AbortController(), client = new RecoveryDiagnosticsClient(controller.signal);
    const large = snapshot("A", [item("root", null), ...Array.from({ length: 3000 }, (_, i) => item(`w-${i}`, "root", "5"))]);
    try {
      const result = client.capture(request(large, true));
      controller.abort();
      await expect(result).rejects.toThrow("snapshot session was lost");
    } finally { await client.close(); }
    expect(() => new RecoveryDiagnosticsClient(controller.signal)).toThrow();
  });

  it("bounds a stuck worker request and cleans up its timer", async () => {
    const client = new RecoveryDiagnosticsClient();
    vi.useFakeTimers();
    try {
      const result = client.capture(request(snapshot("A", []), true));
      const rejection = expect(result).rejects.toThrow("120 second time limit");
      vi.advanceTimersByTime(120_000);
      await rejection;
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); await client.close(); }
  });

  it("lets the main event loop run during a real large comparison", async () => {
    const client = new RecoveryDiagnosticsClient();
    const large = snapshot("A", [item("root", null), ...Array.from({ length: 3000 }, (_, i) => item(`w-${i}`, "root", "5"))]);
    let finished = false, turns = 0;
    try {
      const result = client.capture(request(large, true)).finally(() => { finished = true; });
      while (!finished) { await delay(5); turns += 1; }
      expect((await result).reports).toHaveLength(5);
      expect(turns).toBeGreaterThan(3);
    } finally { await client.close(); }
  }, 20_000);

  it("refuses a worker built from different sources and skips the check in a packaged runtime", async () => {
    await assertRecoveryWorkerCurrent();
    const root = await mkdtemp(path.join(tmpdir(), "scopesigma-worker-sources-"));
    try {
      await assertRecoveryWorkerCurrent(root); // No recorded source present: packaged runtime.
      const { files } = JSON.parse(await readFile(".recovery-worker/sources.json", "utf8")) as { files: string[] };
      expect(files).toContain("src/domain/delta/compare-baselines.ts");
      for (const file of files) await cp(file, path.join(root, file), { recursive: true });
      await assertRecoveryWorkerCurrent(root);
      await writeFile(path.join(root, "src/domain/delta/compare-baselines.ts"), "// edited after the worker build\n", { flag: "a" });
      await expect(assertRecoveryWorkerCurrent(root)).rejects.toThrow("pnpm recovery:build-worker");
      await rm(path.join(root, "scripts/ops/recovery-canonical.ts"));
      await expect(assertRecoveryWorkerCurrent(root)).rejects.toThrow("different sources");
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
