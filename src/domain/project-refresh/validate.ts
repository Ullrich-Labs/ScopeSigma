import { PRODUCT_NAME } from "@/shared/product-name";
import type { ProjectTransferDocument, TransferPhase } from "@/contracts/project-transfer";
import { PROJECT_TRANSFER_LIMITS } from "@/contracts/project-transfer";
import { decimal } from "@/domain/decimal";
import { validateHierarchy } from "@/domain/hierarchy/validate-hierarchy";
import { validatePhaseHierarchy } from "@/domain/phases/validate-phase-hierarchy";
import type { transferIssueCollector } from "@/domain/project-transfer/issues";
import type { CandidateScope, Flat } from "./types";
import { resourceKey, tagKey, totalKeys } from "./units";

export function validateCandidate(scope: Map<string, CandidateScope>, phases: Map<string, Flat<TransferPhase>>, vocabulary: Pick<ProjectTransferDocument, "resourceTypes" | "tags" | "dimensions">, localMoves: string[], issue: ReturnType<typeof transferIssueCollector>) {
  try {
    validateHierarchy([...scope].map(([id, s]) => ({ id, nodeType: s.data.type, parentId: s.parent, lifecycleState: s.lifecycleState })));
    validatePhaseHierarchy([...phases].map(([id, p]) => ({ id, parentPhaseId: p.parent })));
  } catch (error) { issue("E22", "/candidate", (error instanceof Error ? error.message : "Invalid hierarchy.") + (localMoves.length ? ` ${PRODUCT_NAME} moves to review or undo: ${localMoves.join(", ")}.` : "")); }
  for (const [kind, rows] of [["scope", scope], ["phases", phases]] as const) for (const [ref, row] of rows) {
    let cursor: typeof row | undefined = row, depth = 0;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor.data.ref)) { seen.add(cursor.data.ref); depth++; cursor = cursor.parent === null ? undefined : rows.get(cursor.parent) as typeof row | undefined; }
    if (depth > PROJECT_TRANSFER_LIMITS.maxDepth) issue("E22", row.path, `${kind} candidate depth exceeds 64.`, `${kind}:${ref}`);
  }
  if ([...scope.values()].filter(s => s.lifecycleState === "ACTIVE").length > PROJECT_TRANSFER_LIMITS.maxScopeItems || phases.size > PROJECT_TRANSFER_LIMITS.maxPhases) issue("E13", "/candidate", "Candidate exceeds 5,000 active scope items or 1,000 phases.");
  const bounded = (value: string | null | undefined, path: string, subject: string, scale = 6, integer = 12, positive = false) => {
    if (value == null) return;
    const n = decimal(value);
    if (!n.isFinite() || n.isNegative() || (positive && n.isZero()) || n.decimalPlaces() > scale || n.greaterThanOrEqualTo(decimal("10").pow(integer))) issue("E22", path, "Value exceeds numeric storage bounds.", subject);
  };
  for (const [ref, row] of phases) {
    const p = row.data, subject = `phase:${ref}`;
    if (p.startDate && p.finishDate && p.finishDate < p.startDate) issue("E22", row.path, "Phase finish precedes start.", subject);
    if ((p.externalSource == null) !== (p.externalId == null)) issue("E22", row.path, "Phase external source and id must be given together.", subject);
    bounded(p.workingDurationMinutes, row.path, subject);
  }
  const resourceKeys = new Set(vocabulary.resourceTypes?.map(r => r.key)), tagKeys = new Set(vocabulary.tags?.map(tagKey));
  const dimensions = new Map(vocabulary.dimensions?.map(d => [d.key, d]));
  for (const [ref, row] of scope) {
    const s = row.data, subject = `scope:${ref}`;
    if (row.lifecycleState !== "ACTIVE") continue;
    if (s.type === "GROUP" && (s.estimate || s.resources?.length)) issue("E22", row.path, "A GROUP cannot own an active estimate or resource rows.", subject);
    const selectedTags = new Set<string>(), selectedValues = new Set<string>(), selectedDimensions = new Set<string>(), resourcePairs = new Set<string>();
    for (const t of s.tags ?? []) { const key = tagKey(t); if (!tagKeys.has(key) || selectedTags.has(key)) issue("E22", row.path, "Tag is repeated or does not resolve to candidate vocabulary.", subject); selectedTags.add(key); }
    for (const v of s.dimensionValues ?? []) {
      const d = dimensions.get(v.dimension), key = JSON.stringify([v.dimension, v.value]);
      if (!d?.values.some(value => value.key === v.value) || selectedValues.has(key) || (d && !d.isMultiValue && selectedDimensions.has(v.dimension))) issue("E22", row.path, "Dimension is unresolved, repeated or violates single-value membership.", subject);
      selectedValues.add(key); selectedDimensions.add(v.dimension);
    }
    for (const r of s.resources ?? []) {
      const key = resourceKey(r);
      if (!resourceKeys.has(r.resourceType) || (r.phase != null && !phases.has(r.phase)) || resourcePairs.has(key) || (r.percent != null && r.phase == null)) issue("E22", row.path, "Resource is unresolved, repeated or has units without a phase.", subject);
      if (r.percent != null) bounded(decimal(r.percent).div(100).toFixed(), row.path, subject, 4, 5, true);
      resourcePairs.add(key);
    }
    if (s.estimate) {
      const seen = new Set<string>();
      for (const r of s.estimate.phaseAllocation.rows) {
        if (!phases.has(r.phase) || seen.has(r.phase)) issue("E22", row.path, "Estimate allocation phase is repeated or unresolved.", subject);
        seen.add(r.phase); bounded(r.value, row.path, subject);
      }
      for (const key of totalKeys) bounded(s.estimate.calculated?.[key], row.path, subject);
    }
  }
}
