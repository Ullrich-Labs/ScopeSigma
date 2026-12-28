import type {
  EditingCommand,
  EditingError,
  EditingEstimateValues,
  EditingPhase,
  EditingPhaseValues,
  EditingScopeItem,
  EditingScopeValues,
  EditingSnapshot,
} from "@/contracts/editing";
import { estimateDraft, phaseDraft, scopeDraft } from "./decimal-drafts";
import { reapplyEstimateProposal } from "./estimate-reapply";
import { reapplyScopeProposal } from "./phase-reapply";

/**
 * Pure editing draft lifecycle and save-attempt state machine (ticket #236).
 *
 * Centralises the no-silent-overwrite rules (opened base revision, draft, dirty,
 * 409 conflict lookup, reload vs reapply, entity-gone guards, load error) for the
 * phase, scope and estimate editors, together with the no-duplicate-save attempt
 * rules (request-ID replay, unresolved-outcome locking, actor binding).
 */

export function changedFields<T extends object>(base: T, draft: T): Partial<T> {
  return Object.fromEntries(
    (Object.keys(draft) as Array<keyof T>)
      .filter(key => JSON.stringify(base[key]) !== JSON.stringify(draft[key]))
      .map(key => [key, draft[key]]),
  ) as Partial<T>;
}

export function hasChanges(base: object, draft: object): boolean {
  return Object.keys(changedFields(base, draft)).length > 0;
}

export interface EditingConflictError extends Error {
  readonly status: number;
  readonly failure: EditingError;
  readonly currentSnapshot: EditingSnapshot | undefined;
}

export function isEditingConflictError(error: unknown): error is EditingConflictError {
  return (
    error instanceof Error
    && "status" in error
    && (error as { status: unknown }).status === 409
    && "failure" in error
    && typeof (error as { failure: unknown }).failure === "object"
    && (error as { failure: unknown }).failure !== null
  );
}

export type RebaseMode = "reload" | "reapply";

export interface DraftLifecycleAdapter<TBase, TDraft extends object> {
  /** Reference values for dirty detection, patch calculation and conflict comparison. */
  baseValues(base: TBase): TDraft;
  /** Initial draft when the editor opens. Defaults to structuredClone(baseValues(base)). */
  initialDraft?(snapshot: EditingSnapshot, base: TBase): TDraft;
  /** Current saved values extracted from a 409 conflict snapshot, or null if absent. */
  conflictValues(base: TBase, conflictSnapshot: EditingSnapshot): TDraft | null;
  /** Whether the conflict panel should render creation-mode guidance. */
  isCreatingConflict?(base: TBase, conflictSnapshot: EditingSnapshot): boolean;
  /** Resolve the current entity from a freshly fetched snapshot; throw if gone or blocked. */
  resolveFreshBase(base: TBase, fresh: EditingSnapshot): TBase;
  /** Produce the clean reloaded draft for the resolved fresh base. */
  reloadDraft(freshBase: TBase): TDraft;
  /** Merge only the user's changed fields onto the resolved fresh base. */
  reapplyDraft(base: TBase, draft: TDraft, freshBase: TBase, fresh: EditingSnapshot): TDraft;
  /** Fallback message when rebase catches a non-Error value. */
  loadErrorFallback: string;
}

export interface DraftLifecycleState<TBase, TDraft> {
  snapshot: EditingSnapshot;
  base: TBase;
  openedDraft: TDraft;
  draft: TDraft;
  revisionGeneration: number;
  reloading: boolean;
  loadError: Error | null;
}

export interface DraftConflict<TDraft> {
  error: EditingConflictError | null;
  hasConflict: boolean;
  values: TDraft | null;
  creating: boolean;
}

export type RebaseOutcome<TBase, TDraft> =
  | {
    ok: true;
    state: DraftLifecycleState<TBase, TDraft>;
    nextBase: TBase;
    nextDraft: TDraft;
    reloadedDraft: TDraft;
  }
  | {
    ok: false;
    state: DraftLifecycleState<TBase, TDraft>;
    error: Error;
  };

export function createDraftLifecycle<TBase, TDraft extends object>(
  adapter: DraftLifecycleAdapter<TBase, TDraft>,
  snapshot: EditingSnapshot,
  base: TBase,
): DraftLifecycleState<TBase, TDraft> {
  const openedDraft = adapter.initialDraft
    ? adapter.initialDraft(snapshot, base)
    : structuredClone(adapter.baseValues(base));
  return {
    snapshot,
    base,
    openedDraft,
    draft: openedDraft,
    revisionGeneration: 0,
    reloading: false,
    loadError: null,
  };
}

export function updateDraft<TBase, TDraft>(
  state: DraftLifecycleState<TBase, TDraft>,
  next: TDraft | ((current: TDraft) => TDraft),
): DraftLifecycleState<TBase, TDraft> {
  const draft = typeof next === "function" ? (next as (current: TDraft) => TDraft)(state.draft) : next;
  return { ...state, draft };
}

export function deriveDraftConflict<TBase, TDraft extends object>(
  adapter: DraftLifecycleAdapter<TBase, TDraft>,
  base: TBase,
  errors: ReadonlyArray<unknown>,
): DraftConflict<TDraft> {
  const error = errors.find(isEditingConflictError) ?? null;
  const conflictSnapshot = error?.currentSnapshot;
  return {
    error,
    hasConflict: error !== null,
    values: conflictSnapshot ? adapter.conflictValues(base, conflictSnapshot) : null,
    creating: conflictSnapshot && adapter.isCreatingConflict ? adapter.isCreatingConflict(base, conflictSnapshot) : false,
  };
}

export function beginRebase<TBase, TDraft>(
  state: DraftLifecycleState<TBase, TDraft>,
): DraftLifecycleState<TBase, TDraft> {
  return { ...state, reloading: true, loadError: null };
}

export function applyRebase<TBase, TDraft extends object>(
  adapter: DraftLifecycleAdapter<TBase, TDraft>,
  state: DraftLifecycleState<TBase, TDraft>,
  fresh: EditingSnapshot,
  mode: RebaseMode,
): RebaseOutcome<TBase, TDraft> {
  try {
    const nextBase = adapter.resolveFreshBase(state.base, fresh);
    const reloadedDraft = adapter.reloadDraft(nextBase);
    const nextDraft = mode === "reapply"
      ? adapter.reapplyDraft(state.base, state.draft, nextBase, fresh)
      : reloadedDraft;
    return {
      ok: true,
      nextBase,
      nextDraft,
      reloadedDraft,
      state: {
        snapshot: fresh,
        base: nextBase,
        openedDraft: reloadedDraft,
        draft: nextDraft,
        revisionGeneration: state.revisionGeneration + 1,
        reloading: false,
        loadError: null,
      },
    };
  } catch (error) {
    const loadError = error instanceof Error ? error : new Error(adapter.loadErrorFallback);
    return {
      ok: false,
      error: loadError,
      state: { ...state, reloading: false, loadError },
    };
  }
}

export function failRebase<TBase, TDraft extends object>(
  adapter: DraftLifecycleAdapter<TBase, TDraft>,
  state: DraftLifecycleState<TBase, TDraft>,
  error: unknown,
): DraftLifecycleState<TBase, TDraft> {
  return {
    ...state,
    reloading: false,
    loadError: error instanceof Error ? error : new Error(adapter.loadErrorFallback),
  };
}

// ---------------------------------------------------------------------------
// Entity adapters (phase, scope, estimate)
// ---------------------------------------------------------------------------

export function createPhaseDraftAdapter(
  createValues: EditingPhaseValues,
): DraftLifecycleAdapter<EditingPhase | null, EditingPhaseValues> {
  return {
    baseValues: base => phaseDraft(base?.values ?? createValues),
    initialDraft: (_snapshot, base) => (base ? phaseDraft(base.values) : createValues),
    conflictValues: (base, conflictSnapshot) => {
      const row = conflictSnapshot.phases.find(phase => phase.id === base?.id && phase.isCurrent);
      return row ? phaseDraft(row.values) : null;
    },
    resolveFreshBase: (base, fresh) => {
      const current = fresh.phases.find(phase => phase.id === base?.id && phase.isCurrent);
      if (!current || !base) {
        throw new Error("Could not load the latest version of this phase. Close the editor and refresh the project.");
      }
      return current;
    },
    reloadDraft: freshBase => phaseDraft(freshBase!.values),
    reapplyDraft: (base, draft, freshBase) => ({
      ...phaseDraft(freshBase!.values),
      ...changedFields(phaseDraft(base!.values), draft),
    }),
    loadErrorFallback: "Could not load the latest phase details.",
  };
}

export function createScopeDraftAdapter(
  createValues: EditingScopeValues,
): DraftLifecycleAdapter<EditingScopeItem | null, EditingScopeValues> {
  return {
    baseValues: base => scopeDraft(base?.values ?? createValues),
    initialDraft: (_snapshot, base) => (base ? scopeDraft(base.values) : createValues),
    conflictValues: (base, conflictSnapshot) => {
      const row = conflictSnapshot.items.find(item => item.id === base?.id);
      return row ? scopeDraft(row.values) : null;
    },
    isCreatingConflict: base => !base,
    resolveFreshBase: (base, fresh) => {
      const current = base ? fresh.items.find(item => item.id === base.id) ?? null : null;
      if (base && !current) {
        throw new Error("This item has been retired and can no longer be edited. Close the editor and refresh the project.");
      }
      return current;
    },
    reloadDraft: freshBase => scopeDraft(freshBase?.values ?? createValues),
    reapplyDraft: (base, draft, freshBase, fresh) =>
      reapplyScopeProposal(scopeDraft(base?.values ?? createValues), draft, scopeDraft(freshBase?.values ?? createValues), fresh.phases),
    loadErrorFallback: "Could not load the latest saved values.",
  };
}

export const emptyEstimate: EditingEstimateValues = {
  modelVersionId: "",
  inputsJson: {},
  lookupSetVersionIds: [],
  allocations: [],
};

export function createEstimateDraftAdapter(
  initialDraftFn?: (snapshot: EditingSnapshot, item: EditingScopeItem) => EditingEstimateValues,
): DraftLifecycleAdapter<EditingScopeItem, EditingEstimateValues> {
  return {
    baseValues: item => estimateDraft(item.estimate?.values ?? emptyEstimate),
    initialDraft: (snapshot, item) =>
      initialDraftFn ? initialDraftFn(snapshot, item) : estimateDraft(item.estimate?.values ?? emptyEstimate),
    conflictValues: (item, conflictSnapshot) => {
      const conflictItem = conflictSnapshot.items.find(row => row.id === item.id);
      return conflictItem?.estimate?.values ? estimateDraft(conflictItem.estimate.values) : null;
    },
    isCreatingConflict: (item, conflictSnapshot) => {
      const conflictItem = conflictSnapshot.items.find(row => row.id === item.id);
      return !item.estimate && conflictItem?.values.nodeType === "WORK_PACKAGE" && !conflictItem.estimate;
    },
    resolveFreshBase: (item, fresh) => {
      const current = fresh.items.find(row => row.id === item.id);
      if (!current || current.values.nodeType !== "WORK_PACKAGE") {
        throw new Error("This work package can no longer be estimated (it may have been retired or changed). Close the editor and refresh the project.");
      }
      if (!item.estimate && current.estimate) {
        throw new Error("An estimate for this work package was created in the meantime. Close and reopen the editor to see it before making changes.");
      }
      return current;
    },
    reloadDraft: freshItem => estimateDraft(freshItem.estimate?.values ?? emptyEstimate),
    reapplyDraft: (item, draft, freshItem, fresh) =>
      reapplyEstimateProposal(
        estimateDraft(item.estimate?.values ?? emptyEstimate),
        draft,
        estimateDraft(freshItem.estimate?.values ?? emptyEstimate),
        fresh.phases,
      ),
    loadErrorFallback: "Could not load the latest saved estimate.",
  };
}

// ---------------------------------------------------------------------------
// Save-attempt state machine (no-duplicate-save & actor-binding rules)
// ---------------------------------------------------------------------------

export type EditingMutationCommand = Extract<EditingCommand, { requestId: string }>;
export type WithoutRequest<T> = T extends unknown ? Omit<T, "requestId"> : never;
export type EditingSaveCommand = WithoutRequest<EditingMutationCommand>;

type RequestCommand = { requestId: string };

export interface SaveAttempt<T extends RequestCommand = EditingMutationCommand> {
  payload: string;
  requestId: string;
  actorKey: string | null;
  actorHeaders: Record<string, string>;
  command: T;
}

export interface SaveAttemptGate {
  readOnly: boolean;
  blocker: string | null;
}

export interface SaveAttemptState<T extends RequestCommand = EditingMutationCommand> {
  /** Most recent attempt prepared by the user (kept for exact-proposal replay). */
  attempt: SaveAttempt<T> | null;
  /** Attempt whose response was lost; locks out changed proposals and other actors. */
  unresolved: SaveAttempt<T> | null;
  /** Request ID acknowledged after reloading to inspect an unknown outcome. */
  checkedRequestId: string | null;
  /** Refusal message shown when the attempt rule blocks a save. */
  refusal: string | null;
}

export const unresolvedChangeRefusal =
  "Your last save may or may not have gone through, so changed edits cannot be saved yet. Retry the same save, reload and check, or leave without checking.";
export const readOnlySaveRefusal =
  "Editing ended because your name changed or was cleared. This draft cannot be saved, but you can copy your values before closing.";
export const differentActorSaveRefusal =
  "Your last save was sent under your earlier name, so it will not be retried automatically. Reload and check, or leave without checking.";

export const initialSaveAttemptState = Object.freeze({
  attempt: null,
  unresolved: null,
  checkedRequestId: null,
  refusal: null,
});

export type SaveAttemptDecision<T extends RequestCommand = EditingMutationCommand> =
  | { kind: "send"; attempt: SaveAttempt<T>; state: SaveAttemptState<T> }
  | { kind: "refuse"; state: SaveAttemptState<T> };

export function prepareSaveAttempt<T extends RequestCommand>(
  state: SaveAttemptState<T>,
  input: {
    command: WithoutRequest<T>;
    actorKey: string | null;
    actorHeaders: Record<string, string>;
    gate: SaveAttemptGate;
    createRequestId: () => string;
  },
): SaveAttemptDecision<T> {
  if (input.gate.readOnly) {
    return { kind: "refuse", state: { ...state, refusal: readOnlySaveRefusal } };
  }
  if (input.gate.blocker) {
    return { kind: "refuse", state: { ...state, refusal: input.gate.blocker } };
  }
  const payload = JSON.stringify(input.command);
  if (state.unresolved) {
    if (state.unresolved.payload !== payload) {
      return { kind: "refuse", state: { ...state, refusal: unresolvedChangeRefusal } };
    }
    if (state.unresolved.actorKey !== input.actorKey) {
      return { kind: "refuse", state: { ...state, refusal: differentActorSaveRefusal } };
    }
    return { kind: "send", attempt: state.unresolved, state: { ...state, refusal: null } };
  }
  let nextAttempt = state.attempt;
  if (!nextAttempt || nextAttempt.payload !== payload || nextAttempt.actorKey !== input.actorKey) {
    const requestId = input.createRequestId();
    nextAttempt = {
      payload,
      requestId,
      actorKey: input.actorKey,
      actorHeaders: input.actorHeaders,
      command: { ...input.command, requestId } as unknown as T,
    };
  }
  return {
    kind: "send",
    attempt: nextAttempt,
    state: { ...state, attempt: nextAttempt, refusal: null },
  };
}

export function prepareSaveRetry<T extends RequestCommand>(
  state: SaveAttemptState<T>,
  input: { pending: boolean; readOnly: boolean; actorKey: string | null },
): { kind: "send"; attempt: SaveAttempt<T>; state: SaveAttemptState<T> } | { kind: "noop"; state: SaveAttemptState<T> } {
  if (
    state.unresolved
    && !input.pending
    && !input.readOnly
    && state.unresolved.actorKey === input.actorKey
  ) {
    return { kind: "send", attempt: state.unresolved, state: { ...state, refusal: null } };
  }
  return { kind: "noop", state };
}

export function completeSaveAttempt<T extends RequestCommand>(state: SaveAttemptState<T>): SaveAttemptState<T> {
  return { ...state, unresolved: null, checkedRequestId: null };
}

export function failSaveAttempt<T extends RequestCommand>(
  state: SaveAttemptState<T>,
  input: { requestId: string; uncertain: boolean },
): SaveAttemptState<T> {
  const sent = state.attempt?.requestId === input.requestId ? state.attempt : null;
  if (input.uncertain) {
    return {
      ...state,
      unresolved: sent ?? state.unresolved,
      checkedRequestId: null,
    };
  }
  return {
    ...state,
    unresolved: state.unresolved?.requestId === input.requestId ? null : state.unresolved,
  };
}

export function resetSaveAttempt<T extends RequestCommand>(state: SaveAttemptState<T>): SaveAttemptState<T> {
  // A deliberate reset never drops an unresolved attempt: its outcome must be settled first.
  return {
    ...state,
    refusal: null,
    attempt: state.unresolved ? state.attempt : null,
  };
}

export function acknowledgeUnresolvedSave<T extends RequestCommand>(state: SaveAttemptState<T>): SaveAttemptState<T> {
  if (!state.unresolved) return state;
  return { ...state, checkedRequestId: state.unresolved.requestId };
}

export function isUncertainSaveChecked<T extends RequestCommand>(state: SaveAttemptState<T>): boolean {
  return state.unresolved !== null && state.checkedRequestId === state.unresolved.requestId;
}
