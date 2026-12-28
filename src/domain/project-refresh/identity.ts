import { PRODUCT_NAME } from "@/shared/product-name";
import type { ProjectTransferDocument } from "@/contracts/project-transfer";
import { normalizeControlledName } from "@/domain/project-vocabulary";
import type { transferIssueCollector } from "@/domain/project-transfer/issues";
import type { RefreshIdentity } from "./types";
import { phaseMap, scopeMap } from "./units";

const canonicalUuid = /^[sp]-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const identityLike = (ref: string) => /^[a-z]-[0-9a-f-]{8,}$/.test(ref) || /^[a-z]-[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{1,12}$/.test(ref);
export function identityClass(ref: string, kind: "scope" | "phase", base: ReadonlySet<string>, identity: RefreshIdentity) {
  if (!identityLike(ref)) return "new";
  const row = kind === "scope" ? identity.scope.find(s => s.ref === ref) : identity.phases.find(p => p.ref === ref);
  if (!canonicalUuid.test(ref) || !ref.startsWith(kind === "scope" ? "s-" : "p-") || !row) return "unknown";
  if ("lifecycleState" in row && row.lifecycleState === "RETIRED") return base.has(ref) ? "retired-after-base" : "retired-before-base";
  return base.has(ref) ? "active" : "local-new";
}
export function checkBase(file: ProjectTransferDocument, currentSequence: number, identity: RefreshIdentity, issue: ReturnType<typeof transferIssueCollector>) {
  const s = file.source?.changeSequence, at = file.source?.exportedAt;
  if (s === undefined || s < 1 || s > currentSequence) issue("E14", "/source/changeSequence", "No usable base sequence. Start from this project's export, or use Import project to create a new project.");
  if (at) {
    const time = Date.parse(at);
    if (identity.baseReceipt && Date.parse(identity.baseReceipt.createdAt) - time > 10000) issue("E14", "/source/changeSequence", "The base sequence is too high for the export time. Export again.");
    if (identity.nextReceipt && time - Date.parse(identity.nextReceipt.createdAt) > 120000) issue("E14", "/source/changeSequence", "The base sequence is too low for the export time. Export again.");
  }
  issue("W13", "/source", `The base comes from the file and is only checked for plausibility. ${PRODUCT_NAME} edits are protected only if source is unchanged. An edited source or a wrong sequence within the time windows cannot be detected.`
    + (!at ? " The check was impossible: exportedAt is missing." : !identity.baseReceipt ? " The check was impossible: no receipt exists for the base sequence." : ""));
}
export function checkIdentity(file: ProjectTransferDocument, base: ProjectTransferDocument, local: ProjectTransferDocument, identity: RefreshIdentity, sha256: string, issue: ReturnType<typeof transferIssueCollector>) {
  const b = scopeMap(base), bp = phaseMap(base), f = scopeMap(file), fp = phaseMap(file);
  for (const code of [file.project.code, file.source?.projectCode].filter(c => c != null)) if (normalizeControlledName(code) !== normalizeControlledName(local.project.code)) issue("E15", "/project/code", "The file project code must equal this project's code.");
  const classes = new Map<string, ReturnType<typeof identityClass>>();
  let origin = false;
  for (const [kind, rows, baseRows] of [["scope", f, b], ["phase", fp, bp]] as const) {
    const baseRefs = new Set(baseRows.keys());
    for (const [ref, row] of rows) {
      const c = identityClass(ref, kind, baseRefs, identity); classes.set(ref, c);
      if (c === "unknown") issue("E16", `${row.path}/ref`, "This identity ref is damaged, unknown, foreign or the wrong kind. A new item needs a ref such as new-….", `${kind}:${ref}`);
      if (kind === "phase" && c === "retired-after-base") issue("E17", row.path, "This phase was removed after the export. Export again before refreshing the project.", `phase:${ref}`);
      if (c === "retired-before-base") issue("E17", row.path, "Retirement is terminal. Use a new-… ref for a new item.", `${kind}:${ref}`);
      if (baseRows.has(ref)) origin = true;
    }
  }
  const root = local.scope?.ref;
  if (root && file.scope?.ref !== root) issue("E18", "/scope", "Keep the existing project's root identity; scope cannot be omitted.");
  if ((b.size || bp.size) && !origin) issue("E24", "/source", "This file is not an export of this project: no base identity resolves.");
  if (identity.sourceReferences.includes(`project-transfer:sha256:${sha256}`)) issue("E27", "/source", "This exact file was already applied. Export again before the next round of edits.");
  if (identity.vocabularyChangedSince) issue("E28", "/source", "Project vocabulary was renamed or retired after the base, including possibly unused entries. Export again.");
  if (identity.refreshSequences.some(s => s > (file.source?.changeSequence ?? 0))) issue("W12", "/source", "A refresh committed after this base. This file may repeat changes from that refresh, undo later edits back to it, or add items that duplicate items it added. Export again and start from the current state.");
  return classes;
}
