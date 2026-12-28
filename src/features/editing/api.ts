"use client";
import { recordAction } from "@/features/diagnostics/capture";
import { plainError } from "@/shared/plain-language";

import { useMutation } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import type { EditingCommand, EditingError, EditingMutationResult, EditingResult, EditingSnapshot } from "@/contracts/editing";
import { browserActorHeaders, getWriteActorKey } from "@/features/attribution/browser-actor";
import {
  acknowledgeUnresolvedSave,
  changedFields,
  completeSaveAttempt,
  failSaveAttempt,
  hasChanges,
  initialSaveAttemptState,
  isUncertainSaveChecked,
  prepareSaveAttempt,
  prepareSaveRetry,
  resetSaveAttempt,
  unresolvedChangeRefusal,
  type EditingMutationCommand,
  type EditingSaveCommand,
  type SaveAttempt,
  type SaveAttemptState,
  type WithoutRequest,
} from "@/features/editing/draft-lifecycle";
import { useEditorReport, useEditorSaveGate } from "@/features/editing/editor-session";

export { changedFields, hasChanges, unresolvedChangeRefusal, type EditingSaveCommand };

export class EditingRequestError extends Error {
  constructor(readonly status: number, readonly failure: EditingError) { super(plainError(failure, status)); }
  get currentSnapshot() { return this.failure.details?.currentSnapshot; }
}

/** A failure without a server answer (network loss, unreadable response) may follow a committed save. */
export function isUncertainSaveError(error: unknown): boolean {
  return error !== null && error !== undefined && !(error instanceof EditingRequestError);
}

export async function editingCommand<T extends EditingResult>(projectId: string, command: EditingCommand | { action: "calculators.ensureBuiltIns" }, actorHeaders: Record<string, string> = browserActorHeaders()): Promise<T> {
  const response = await fetch(`/api/projects/${projectId}/editing`, {
    method: "POST", headers: { "Content-Type": "application/json", ...actorHeaders }, body: JSON.stringify(command),
  });
  const value = await response.json();
  if (!response.ok) throw new EditingRequestError(response.status, value.error ?? {
    code: "EDITING_UNAVAILABLE", message: "The change could not be saved. Try again.", retryable: true,
  });
  return value as T;
}

// Mirrors lazyBuiltInModelKeys in the server definitions bootstrap.
const lazyBuiltInFamilies = ["pert", "service", "admin_duration"] as const;

export async function loadEditing(projectId: string, signal?: AbortSignal, onProvisioned?: () => void): Promise<EditingSnapshot> {
  const response = await fetch(`/api/projects/${projectId}/editing`, { cache: "no-store", signal });
  const value = await response.json();
  if (!response.ok) throw new EditingRequestError(response.status, value.error ?? {
    code: "EDITING_UNAVAILABLE", message: "Could not load editing data. Try again.", retryable: true,
  });
  const snapshot = value as EditingSnapshot;
  if (onProvisioned && getWriteActorKey() && !lazyBuiltInFamilies.every(family => snapshot.models.some(model => model.familyKey === family))) {
    signal?.throwIfAborted();
    let upgraded: EditingSnapshot;
    try {
      upgraded = await editingCommand<EditingSnapshot>(projectId, { action: "calculators.ensureBuiltIns" });
    } catch {
      // Editing remains available. A later load can retry provisioning.
      signal?.throwIfAborted();
      return snapshot;
    }
    onProvisioned();
    return upgraded;
  }
  return snapshot;
}

export function useEditingSave(projectId: string, onSaved: (result: EditingMutationResult, command: EditingMutationCommand) => void) {
  const save = useProjectEditorSave<EditingMutationCommand>({
    submit: (command, headers) => editingCommand<EditingMutationResult>(projectId, command, headers),
    onSaved: (result, command) => {
      if (command.action.startsWith("scope.")) recordAction("item.saved", { projectId });
      if (command.action.startsWith("estimate.")) recordAction("estimate.saved", { projectId });
      onSaved(result, command);
    },
    onFailed: command => {
      if (command.action.startsWith("scope.")) recordAction("item.save_failed", { projectId });
    },
  });
  const { busy, error, uncertain, reset, save: send, submittedCommand: command } = save;
  return { busy, error, uncertain, reset, save: send, submittedValues: command ? "values" in command ? command.values : "patch" in command ? command.patch : command : undefined };
}

export function useProjectEditorSave<T extends { requestId: string }>({ submit, onSaved, onFailed, gcTime }: {
  submit: (command: T, actorHeaders: Record<string, string>) => Promise<EditingMutationResult>;
  onSaved: (result: EditingMutationResult, command: T) => void;
  onFailed?: (command: T) => void;
  gcTime?: number;
}) {
  // Save-attempt rules (request-ID replay, unresolved-outcome lock, actor binding;
  // D-137 / ADR-075 §4.8–4.9) live in draft-lifecycle.ts so node tests cover them.
  const [attemptState, setAttemptState] = useState<SaveAttemptState<T>>(initialSaveAttemptState);
  const stateRef = useRef<SaveAttemptState<T>>(attemptState);
  const commitState = (next: SaveAttemptState<T>) => { stateRef.current = next; setAttemptState(next); };
  const gate = useEditorSaveGate();
  const mutation = useMutation({
    gcTime,
    mutationFn: ({ command, actorHeaders }: { command: T; actorHeaders: Record<string, string> }) => submit(command, actorHeaders),
    onSuccess: (result, { command }) => {
      commitState(completeSaveAttempt(stateRef.current));
      onSaved(result, command);
    },
    onError: (error, { command }) => {
      onFailed?.(command);
      commitState(failSaveAttempt(stateRef.current, { requestId: command.requestId, uncertain: isUncertainSaveError(error) }));
    },
  });
  const send = (sent: SaveAttempt<T>) => { mutation.mutate({ command: sent.command, actorHeaders: sent.actorHeaders }); };
  const retry = () => {
    const decision = prepareSaveRetry(stateRef.current, { pending: mutation.isPending, readOnly: gate.readOnly, actorKey: getWriteActorKey() });
    if (decision.kind === "send") { commitState(decision.state); send(decision.attempt); }
  };
  const uncertain = attemptState.unresolved !== null;
  useEditorReport({
    busy: mutation.isPending,
    busyReason: "Saving…",
    uncertain,
    uncertainChecked: isUncertainSaveChecked(attemptState),
    retry: uncertain && !gate.readOnly ? retry : undefined,
    acknowledge: () => { commitState(acknowledgeUnresolvedSave(stateRef.current)); },
  });
  const refusalError = useMemo(() => attemptState.refusal ? new Error(attemptState.refusal) : null, [attemptState.refusal]);
  return {
    busy: mutation.isPending,
    error: refusalError ?? mutation.error,
    uncertain,
    submittedCommand: mutation.variables?.command,
    reset: () => {
      mutation.reset();
      commitState(resetSaveAttempt(stateRef.current));
    },
    save: (command: WithoutRequest<T>) => {
      const decision = prepareSaveAttempt(stateRef.current, {
        command,
        actorKey: getWriteActorKey(),
        actorHeaders: browserActorHeaders(),
        gate,
        createRequestId: () => crypto.randomUUID(),
      });
      commitState(decision.state);
      if (decision.kind === "send") send(decision.attempt);
    },
  };
}

export const optionalText = (value: string) => value.length ? value : null;
