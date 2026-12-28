import type { LifecycleState } from "@/shared/enumerations";
type VocabularyLifecycle = LifecycleState;
export interface VocabularyOriginal { id: string; label: string; createdSequence?: number }
export interface VocabularyRevision { id: string; entryId: string; changeSequence: number; label: string; lifecycleState: VocabularyLifecycle }
export interface ResolvedVocabulary { id: string; label: string; lifecycleState: VocabularyLifecycle; revisionId: string | null }

/** Immutable definitions at a pinned project sequence. Input order never selects a revision. */
export function resolveVocabularyAsOf(originals: readonly VocabularyOriginal[], revisions: readonly VocabularyRevision[], sequence: number): Map<string, ResolvedVocabulary> {
  const resolved = new Map<string, ResolvedVocabulary>();
  const latest = new Map<string, VocabularyRevision>();
  for (const revision of revisions) {
    if (revision.changeSequence <= sequence && (!latest.has(revision.entryId) || latest.get(revision.entryId)!.changeSequence < revision.changeSequence)) latest.set(revision.entryId, revision);
  }
  for (const original of originals) {
    if (original.createdSequence !== undefined && original.createdSequence > sequence) continue;
    const revision = latest.get(original.id);
    resolved.set(original.id, { id: original.id, label: revision?.label ?? original.label, lifecycleState: revision?.lifecycleState ?? "ACTIVE", revisionId: revision?.id ?? null });
  }
  return resolved;
}
