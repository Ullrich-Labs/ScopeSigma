"use client";

import { useRef, useState } from "react";
import type { EditingSnapshot } from "@/contracts/editing";
import { loadEditing } from "@/features/editing/api";
import {
  applyRebase,
  beginRebase,
  changedFields,
  createDraftLifecycle,
  deriveDraftConflict,
  failRebase,
  hasChanges,
  updateDraft,
  type DraftConflict,
  type DraftLifecycleAdapter,
  type DraftLifecycleState,
  type RebaseMode,
} from "@/features/editing/draft-lifecycle";

export interface RebasedEvent<TBase, TDraft> {
  nextBase: TBase;
  nextDraft: TDraft;
  reloadedDraft: TDraft;
  snapshot: EditingSnapshot;
  mode: RebaseMode;
}

export function useDraftLifecycle<TBase, TDraft extends object>({
  adapter,
  initialSnapshot,
  initialBase,
  loadSnapshot = loadEditing,
}: {
  adapter: DraftLifecycleAdapter<TBase, TDraft>;
  initialSnapshot: EditingSnapshot;
  initialBase: TBase;
  loadSnapshot?: (projectId: string) => Promise<EditingSnapshot>;
}) {
  const [state, setState] = useState<DraftLifecycleState<TBase, TDraft>>(() =>
    createDraftLifecycle(adapter, initialSnapshot, initialBase),
  );
  const stateRef = useRef(state);

  const setDraft = (next: TDraft | ((current: TDraft) => TDraft)) => {
    setState(current => {
      const updated = updateDraft(current, next);
      stateRef.current = updated;
      return updated;
    });
  };

  const rebase = async (mode: RebaseMode, onRebased?: (event: RebasedEvent<TBase, TDraft>) => void) => {
    const loading = beginRebase(stateRef.current);
    stateRef.current = loading;
    setState(loading);
    try {
      const fresh = await loadSnapshot(loading.snapshot.project.id);
      const outcome = applyRebase(adapter, stateRef.current, fresh, mode);
      stateRef.current = outcome.state;
      setState(outcome.state);
      if (outcome.ok) {
        onRebased?.({
          nextBase: outcome.nextBase,
          nextDraft: outcome.nextDraft,
          reloadedDraft: outcome.reloadedDraft,
          snapshot: fresh,
          mode,
        });
      }
    } catch (error) {
      const failed = failRebase(adapter, stateRef.current, error);
      stateRef.current = failed;
      setState(failed);
    }
  };

  const baseValues = adapter.baseValues(state.base);
  const dirty = hasChanges(baseValues, state.draft);
  const openedDirty = hasChanges(state.openedDraft, state.draft);

  return {
    snapshot: state.snapshot,
    base: state.base,
    openedDraft: state.openedDraft,
    draft: state.draft,
    revisionGeneration: state.revisionGeneration,
    reloading: state.reloading,
    loadError: state.loadError,
    baseValues,
    dirty,
    openedDirty,
    patch: () => changedFields(baseValues, state.draft),
    setDraft,
    rebase,
    conflict: (...errors: unknown[]): DraftConflict<TDraft> =>
      deriveDraftConflict(adapter, state.base, errors),
  };
}
