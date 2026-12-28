import { createHash } from "node:crypto";
import { comparisonMetrics, type BaselineSnapshot, type ComparisonMetric } from "@/contracts/baseline-delta";
import { renderBaselineReport } from "@/domain/delta/baseline-report";
import { compareBaselines } from "@/domain/delta/compare-baselines";
import { canonicalJson, fingerprint } from "./recovery-canonical";

export type DiagnosticsRequest = { projectId: string; snapshot: BaselineSnapshot; onlyBaseline: boolean };
export type DiagnosticsResult = {
  baseline: { projectId: string; baselineId: string; snapshotSequence: number; sha256: string };
  reports: Array<{ projectId: string; baselineAId: string; baselineBId: string; metric: ComparisonMetric;
    comparisonSha256: string; reportSha256: string }>;
};

/** One instance per capture; retain only the preceding baseline for each project. */
export class RecoveryDiagnostics {
  private previous: BaselineSnapshot | undefined;

  capture({ projectId, snapshot, onlyBaseline }: DiagnosticsRequest): DiagnosticsResult {
    snapshot.changes.sort((a, b) => a.sequence - b.sequence || canonicalJson(a).localeCompare(canonicalJson(b)));
    const baseline = { projectId, baselineId: snapshot.baseline.id, snapshotSequence: snapshot.baseline.snapshotSequence, sha256: fingerprint(snapshot) };
    const reports: DiagnosticsResult["reports"] = [];
    const previous = this.previous?.project.id === projectId ? this.previous : undefined;
    if (previous || onlyBaseline) {
      const a = previous ?? snapshot;
      for (const metric of comparisonMetrics) {
        const comparison = compareBaselines(a, snapshot, metric);
        if (!comparison.reconciled) throw new Error("Recovery verification found a baseline reconciliation failure.");
        reports.push({ projectId, baselineAId: a.baseline.id, baselineBId: snapshot.baseline.id, metric,
          comparisonSha256: fingerprint(comparison), reportSha256: createHash("sha256").update(renderBaselineReport(comparison)).digest("hex") });
      }
    }
    this.previous = snapshot;
    return { baseline, reports };
  }
}
