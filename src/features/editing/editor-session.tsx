"use client";
import { isLeavingInvalidSession } from "@/features/auth/client-session";
import { recordAction } from "@/features/diagnostics/capture";
import { interactionStamp } from "@/features/shell/user-interaction";
import { focusRequester } from "./guard-focus-return";
import { dismissNavigationForms, observeNavigationForms, openNavigationForms } from "./navigation-forms";
/**
 * Workspace-level editor-session owner and transition guard (D-137 / ADR-075 decision 4).
 *
 * The session (target, stable ID, actor, read-only flag) lives here, independent of the
 * host that renders the editor. `EditorModal` renders either as a native modal (estimate,
 * retirement, phase and setup editors until slices 9–10) or, inside `PaneEditorProvider`, as a
 * docked details-pane activity (Change Set chooser and item editor, slice 8). Editors keep their draft, captured base, preview
 * fingerprint and save request identity in their own component state; the session keys
 * that component, so its lifetime is the session's lifetime. Edit permission is separate
 * from that lifetime: a profile change ends Edit but keeps an editor with unsaved work
 * open read-only. Editor parts report dirty, unsaved control input, busy and
 * unknown-outcome state through `useEditorReport`, and every path that leaves or
 * replaces the editor calls `guard`.
 */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import {
  actorChangeOutcome, aggregateReports, cleanSessionStatus, decideTransition, guardActionLabel, guardActions, guardCopy, initialPhase,
  protectsUnload, reconcilePrompt, sameSessionStatus,
  type ActorChangeOutcome, type EditorReport, type EditorSessionStatus, type GuardAction, type GuardPhase, type GuardPromptKind, type SessionFacts,
} from "@/features/editing/editor-session-state";

export interface EditorSession<T> { id: string; target: T; actorKey: string | null; readOnly: boolean }
type Intent = () => void;
/** `afterSuccess`: a pane close requested while a save runs also continues when the save succeeds (ADR-075 §4.7). */
export interface GuardOptions { afterSuccess?: "close" | "back"; navigation?: true }
export interface EditorReportEntry extends EditorReport { retry?: () => void; acknowledge?: () => void }
interface WorkspaceDraftReport extends EditorReport { discard: () => void }
interface GuardPrompt { kind: GuardPromptKind; phase: GuardPhase; intent: Intent | null; actorKey: string | null; busyReason: string | null; error?: string;
  navigationForms?: readonly HTMLElement[];
  navigation?: true;
  /** The control that requested the transition; focus returns there after "Discard and continue" (R1 follow-up a). */
  requester: HTMLElement | null;
  /** A pane close (× or Back to grid) queued behind a running save: it also runs when that save succeeds (R3 follow-up a). */
  afterSuccess?: GuardOptions["afterSuccess"] }
export type ReloadResult = { status: "ok" } | { status: "failed"; message: string } | { status: "stale" };

interface ReportApi {
  report: (key: string, entry: EditorReportEntry) => void;
  remove: (key: string) => void;
  registerRoot: (element: HTMLElement | null) => () => void;
}
/** Session facts and actions the editor host shows inside the editor (ADR-075 §4.8–4.9). */
export interface EditorSessionState {
  unsavedInput: boolean;
  pending: boolean;
  uncertain: boolean;
  uncertainChecked: boolean;
  readOnly: boolean;
  /** A known reason the save is invalid now (missing Change Set, removed target); the proposal is kept. */
  blocker: string | null;
  retry: () => void;
  reload: () => Promise<ReloadResult>;
}
const EditorReportContext = createContext<ReportApi | null>(null);
const EditorSessionStateContext = createContext<EditorSessionState | null>(null);

/** Report this editor part's state to the active session. Outside a session it does nothing. */
export function useEditorReport(entry: EditorReportEntry) {
  const api = useContext(EditorReportContext);
  const key = useId();
  // Runs after every render: the session only re-renders when the aggregate changes.
  useEffect(() => { api?.report(key, entry); });
  useEffect(() => () => api?.remove(key), [api, key]);
}

/** The editor host (today `EditorModal`) registers its root and reads the session state. */
export function useEditorHost() {
  return { api: useContext(EditorReportContext), state: useContext(EditorSessionStateContext) };
}

/** Save hooks refuse to send while the session is read-only or a known blocker applies. */
export function useEditorSaveGate() {
  const state = useContext(EditorSessionStateContext);
  return { readOnly: state?.readOnly ?? false, blocker: state?.blocker ?? null };
}

export interface EditorSessionController<T> {
  session: EditorSession<T> | null;
  status: EditorSessionStatus;
  /** Start a session unguarded. Callers reach it through `guard` (see `begin`). */
  start: (target: T) => void;
  /** Leave or replace the current editor through the guard, then start a new session. */
  begin: (target: T) => void;
  /** End the session without asking: its own Cancel/Save already decided. Pass the session ID to end only that session. */
  end: (sessionId?: string) => boolean;
  /** The current session ID, read at call time (safe in late async callbacks). */
  activeSessionId: () => string | null;
  /** Every path that leaves or replaces the editor calls this; `intent` runs only when allowed. */
  guard: (intent: Intent, options?: GuardOptions) => void;
  /**
   * The pane transition queued with `afterSuccess` behind the given session's running save, if that prompt is still
   * open under the same actor. The caller runs it after the successful save ended the session (R3 follow-up a).
   */
  takeQueued: (sessionId: string) => Intent | null;
  /** Resume a navigation waiting for a successful save, once the remaining draft reports settle. */
  resumeAfterSave: (sessionId?: string) => boolean;
  /** Apply a profile change to the session (called while rendering when the actor key changed). */
  actorChanged: (actorKey: string | null) => ActorChangeOutcome;
  /** The workspace supplies how to reload the saved project for Reload and check. */
  setReloader: (reload: () => Promise<unknown>) => void;
  /** Called synchronously whenever a session ends, on every path (own Cancel/Save, a continued guard, a profile change), before any continuation runs. */
  setEndListener: (listener: ((sessionId: string) => void) | null) => void;
  reportApi: ReportApi;
  reportDraft: (key: string, report: WorkspaceDraftReport) => void;
  removeDraft: (key: string) => void;
  prompt: GuardPrompt | null;
  keepEditing: () => void;
  continueTransition: () => void;
  retryFromPrompt: () => void;
  reloadFromPrompt: () => Promise<void>;
  /** Retry the unresolved save with its same command, Change Set, request ID and actor. */
  retry: () => void;
  /** Reload the saved project; a superseded completion reports "stale" and changes nothing. */
  reloadSession: () => Promise<ReloadResult>;
  focusEditor: () => void;
}

export function useEditorSessionController<T>(actorKey: string | null): EditorSessionController<T> {
  const [session, setSession] = useState<EditorSession<T> | null>(null);
  const [status, setStatus] = useState<EditorSessionStatus>(cleanSessionStatus);
  const [prompt, setPrompt] = useState<GuardPrompt | null>(null);
  const [protect, setProtect] = useState(false);
  const sessionRef = useRef<EditorSession<T> | null>(null);
  const promptRef = useRef<GuardPrompt | null>(null);
  const queuedNavigation = useRef<GuardPrompt | null>(null);
  const [readyNavigation, setReadyNavigation] = useState<GuardPrompt | null>(null);
  const reports = useRef(new Map<string, EditorReportEntry>());
  const drafts = useRef(new Map<string, WorkspaceDraftReport>());
  const counter = useRef(0);
  const generation = useRef(0);
  const reloader = useRef<(() => Promise<unknown>) | null>(null);
  const endListener = useRef<((sessionId: string) => void) | null>(null);
  const root = useRef<HTMLElement | null>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const actorRef = useRef(actorKey);
  useEffect(() => { actorRef.current = actorKey; }, [actorKey]);
  useEffect(observeNavigationForms, []);

  const facts = useCallback((): SessionFacts => ({
    active: sessionRef.current !== null || drafts.current.size > 0,
    readOnly: !!sessionRef.current?.readOnly,
  }), []);
  const guardStatus = useCallback(() => {
    const editorReports = sessionRef.current ? reports.current.values() : [];
    return aggregateReports([...editorReports, ...drafts.current.values()]);
  }, []);
  const showPrompt = useCallback((next: GuardPrompt | null) => { promptRef.current = next; setPrompt(next); }, []);
  const refreshGuard = useCallback(() => {
    const current = facts();
    const next = guardStatus();
    setProtect(protectsUnload(current.active, next));
    if (queuedNavigation.current && !next.pending) {
      setReadyNavigation(queuedNavigation.current);
      return;
    }
    // Re-decide an open prompt so it never goes stale (blocked → finished, unknown → resolved).
    const open = promptRef.current;
    if (!open) return;
    const hasForm = open.navigationForms?.some(form => form.isConnected);
    const reconciled = reconcilePrompt(open, { ...current, active: current.active || !!hasForm }, { ...next, unsaved: next.unsaved || !!hasForm });
    if (reconciled !== open) showPrompt({ ...open, ...reconciled, error: undefined });
  }, [facts, guardStatus, showPrompt]);
  const refreshStatus = useCallback(() => {
    const next = aggregateReports(reports.current.values());
    setStatus(current => sameSessionStatus(current, next) ? current : next);
    refreshGuard();
  }, [refreshGuard]);
  const reportDraft = useCallback((key: string, report: WorkspaceDraftReport) => {
    drafts.current.set(key, report);
    refreshGuard();
  }, [refreshGuard]);
  const removeDraft = useCallback((key: string) => {
    if (drafts.current.delete(key)) refreshGuard();
  }, [refreshGuard]);
  const closeWorkspaceDrafts = useCallback(() => {
    const open = [...drafts.current.values()];
    if (!open.length) return;
    drafts.current.clear();
    refreshGuard();
    for (const draft of open) draft.discard();
  }, [refreshGuard]);
  const reportApi = useMemo<ReportApi>(() => ({
    report: (key, entry) => { reports.current.set(key, entry); refreshStatus(); },
    remove: key => { if (reports.current.delete(key)) refreshStatus(); },
    registerRoot: element => {
      root.current = element;
      if (!element) return () => {};
      const track = (event: FocusEvent) => { if (event.target instanceof HTMLElement) lastFocus.current = event.target; };
      element.addEventListener("focusin", track);
      return () => {
        element.removeEventListener("focusin", track);
        if (root.current === element) { root.current = null; lastFocus.current = null; }
      };
    },
  }), [refreshStatus]);

  const end = useCallback((sessionId?: string) => {
    if (sessionId !== undefined && sessionRef.current?.id !== sessionId) return false;
    generation.current += 1;
    const ended = sessionRef.current?.id ?? null;
    sessionRef.current = null; setSession(null);
    if (ended) endListener.current?.(ended);
    if (queuedNavigation.current && !guardStatus().pending) setReadyNavigation(queuedNavigation.current);
    // A read-only session's check outlives the session; it then shows the resolved copy.
    if (!queuedNavigation.current && promptRef.current?.kind !== "actor-changed") showPrompt(null);
    return true;
  }, [guardStatus, showPrompt]);
  const activeSessionId = useCallback(() => sessionRef.current?.id ?? null, []);
  const start = useCallback((target: T) => {
    counter.current += 1; generation.current += 1;
    const next = { id: `editor-session-${counter.current}`, target, actorKey: actorRef.current, readOnly: false };
    sessionRef.current = next; setSession(next);
  }, []);
  const guard = useCallback((intent: Intent, options?: GuardOptions) => {
    if (promptRef.current) return;
    const current = guardStatus();
    const session = facts();
    const forms = options?.navigation ? openNavigationForms() : [];
    const hasForm = forms.length > 0;
    const decision = decideTransition({ ...session, active: session.active || hasForm }, { ...current, unsaved: current.unsaved || hasForm });
    if (decision.kind === "proceed") {
      if (decision.endsSession && sessionRef.current) end();
      if (options?.navigation) closeWorkspaceDrafts();
      intent();
      return;
    }
    const requester = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    showPrompt({ kind: decision.prompt, phase: initialPhase(decision.prompt, current), intent, actorKey: actorRef.current, busyReason: current.busyReason, requester, navigationForms: hasForm ? forms : undefined,
      navigation: options?.navigation, afterSuccess: decision.prompt === "blocked" ? options?.afterSuccess : undefined });
  }, [closeWorkspaceDrafts, end, facts, guardStatus, showPrompt]);
  const resumeAfterSave = useCallback((sessionId?: string) => {
    if (sessionId !== undefined && sessionRef.current?.id !== sessionId) return false;
    const open = promptRef.current;
    if (!open?.navigation || open.kind !== "blocked" || !open.intent || open.actorKey !== actorRef.current) return false;
    queuedNavigation.current = open;
    if (!guardStatus().pending) setReadyNavigation(open);
    return true;
  }, [guardStatus]);

  useEffect(() => {
    if (!readyNavigation) return;
    // Let the successful save commit its UI and reports before checking the
    // guard again. Another draft or unresolved operation can still stop it.
    const frame = requestAnimationFrame(() => {
      setReadyNavigation(null);
      if (queuedNavigation.current !== readyNavigation || guardStatus().pending) return;
      queuedNavigation.current = null;
      if (readyNavigation.actorKey !== actorKey || !readyNavigation.intent) return;
      showPrompt(null);
      guard(readyNavigation.intent, { navigation: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [actorKey, guard, guardStatus, readyNavigation, showPrompt]);

  const takeQueued = useCallback((sessionId: string): Intent | null => {
    const open = promptRef.current;
    if (!open?.afterSuccess || !open.intent || open.actorKey !== actorRef.current || sessionRef.current?.id !== sessionId) return null;
    return open.intent;
  }, []);
  const begin = useCallback((target: T) => guard(() => start(target)), [guard, start]);

  const focusEditor = useCallback(() => {
    requestAnimationFrame(() => {
      const element = root.current;
      if (!element?.isConnected) return;
      const previous = lastFocus.current;
      if (previous?.isConnected && element.contains(previous) && !previous.matches(":disabled")) { previous.focus(); return; }
      const control = element.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)');
      if (control) { control.focus(); return; }
      // Every control can be disabled while a save runs: keep focus in the editor.
      const heading = element.querySelector<HTMLElement>("h2") ?? element;
      if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
      heading.focus();
    });
  }, []);
  const keepEditing = useCallback(() => { queuedNavigation.current = null; setReadyNavigation(null); showPrompt(null); focusEditor(); }, [focusEditor, showPrompt]);
  const continueTransition = useCallback(() => {
    const open = promptRef.current;
    // A key or pointer press after this point is the user's own move; the fallback focus below never overrides it (#566).
    const stamp = interactionStamp();
    queuedNavigation.current = null;
    // Never resume an intent requested under an earlier actor.
    const intent = open?.actorKey === actorRef.current ? open?.intent : null;
    const forms = open?.navigationForms;
    // The guard closes and the transition renders within this activation, so focus already rests on a control when the
    // next key arrives: an immediate Tab moves on from there natively instead of leaving a removed dialog (#566).
    flushSync(() => {
      showPrompt(null);
      setReadyNavigation(null);
      end();
      if (intent) {
        closeWorkspaceDrafts();
        if (!forms) intent();
      }
    });
    if (intent && forms) flushSync(() => {
      dismissNavigationForms(forms);
      intent();
    });
    if (open) focusRequester(open.requester, !!intent && open.afterSuccess === "back" && open.kind === "discard", stamp);
  }, [closeWorkspaceDrafts, end, showPrompt]);
  const retry = useCallback(() => {
    [...reports.current.values()].find(entry => entry.retry)?.retry?.();
  }, []);
  const retryFromPrompt = useCallback(() => { showPrompt(null); retry(); focusEditor(); }, [focusEditor, retry, showPrompt]);
  const reloadSession = useCallback(async (): Promise<ReloadResult> => {
    const mine = ++generation.current;
    const sessionId = sessionRef.current?.id ?? null;
    const current = () => mine === generation.current && (sessionRef.current?.id ?? null) === sessionId;
    try { await reloader.current?.(); }
    catch (error) { return current() ? { status: "failed", message: error instanceof Error ? error.message : "Could not reload the project. Try again." } : { status: "stale" }; }
    if (!current()) return { status: "stale" };
    for (const entry of reports.current.values()) if (entry.uncertain) entry.acknowledge?.();
    return { status: "ok" };
  }, []);
  const reloadFromPrompt = useCallback(async () => {
    const open = promptRef.current;
    if (!open) return;
    const reloading: GuardPrompt = { ...open, phase: "reloading", error: undefined };
    showPrompt(reloading);
    const result = await reloadSession();
    if (result.status === "stale" || promptRef.current !== reloading) return;
    showPrompt(result.status === "ok" ? { ...open, phase: "checked", error: undefined } : { ...open, phase: "reload-failed", error: result.message });
  }, [reloadSession, showPrompt]);
  const setReloader = useCallback((reload: () => Promise<unknown>) => { reloader.current = reload; }, []);
  const setEndListener = useCallback((listener: ((sessionId: string) => void) | null) => { endListener.current = listener; }, []);
  // Called while rendering (React's adjust-state-on-change pattern): it reads session
  // state, not the ref, so a repeated render reaches the same outcome.
  const actorChanged = useCallback((nextActor: string | null): ActorChangeOutcome => {
    // An open prompt belongs to the earlier actor: drop it and ignore its pending reload.
    generation.current += 1;
    queuedNavigation.current = null;
    if (readyNavigation) setReadyNavigation(null);
    if (promptRef.current) showPrompt(null);
    if (!session) return "keep";
    const outcome = actorChangeOutcome(session.actorKey, nextActor, aggregateReports(reports.current.values()));
    if (outcome === "end") { sessionRef.current = null; setSession(null); endListener.current?.(session.id); }
    if (outcome === "read-only" && !session.readOnly) { const next = { ...session, readOnly: true }; sessionRef.current = next; setSession(next); }
    return outcome;
  }, [readyNavigation, session, showPrompt]);

  useEffect(() => {
    if (!protect) return;
    const listener = (event: BeforeUnloadEvent) => {
      if (isLeavingInvalidSession()) return;
      // An accepted app navigation ends the session before the effect is removed.
      if (protectsUnload(facts().active, guardStatus())) event.preventDefault();
    };
    window.addEventListener("beforeunload", listener);
    return () => window.removeEventListener("beforeunload", listener);
  }, [facts, guardStatus, protect]);

  return { session, status, start, begin, end, activeSessionId, guard, takeQueued, resumeAfterSave, actorChanged, setReloader, setEndListener, reportApi, reportDraft, removeDraft, prompt, keepEditing, continueTransition,
    retryFromPrompt, reloadFromPrompt, retry, reloadSession, focusEditor };
}

type AnyController = EditorSessionController<unknown>;
const EditorGuardContext = createContext<AnyController | null>(null);

export function EditorSessionProvider<T>({ controller, children }: { controller: EditorSessionController<T>; children: ReactNode }) {
  return <EditorGuardContext.Provider value={controller as unknown as AnyController}>{children}</EditorGuardContext.Provider>;
}

const immediate = (intent: Intent) => intent();
/** The shared guard. Outside a session provider every transition proceeds at once. */
export function useEditorGuard(): (intent: Intent, options?: GuardOptions) => void {
  return useContext(EditorGuardContext)?.guard ?? immediate;
}

/** Call when a workspace draft has been successfully saved. */
export function useWorkspaceSaveCompletion() {
  return useContext(EditorGuardContext)?.resumeAfterSave;
}

/** Register form input held by a dialog outside the item editor session. */
export function useWorkspaceDraft(report: WorkspaceDraftReport, enabled = true): boolean {
  const controller = useContext(EditorGuardContext);
  const register = enabled ? controller?.reportDraft : undefined;
  const remove = enabled ? controller?.removeDraft : undefined;
  const key = useId();
  useLayoutEffect(() => { register?.(key, report); });
  useLayoutEffect(() => () => remove?.(key), [key, remove]);
  return !!register;
}

/** Scope that connects the active session's editor parts to the controller. */
export function EditorSessionScope({ blocker = null, children }: { blocker?: string | null; children: ReactNode }) {
  const controller = useContext(EditorGuardContext);
  const status = controller?.status ?? cleanSessionStatus;
  const readOnly = !!controller?.session?.readOnly;
  const retry = controller?.retry, reload = controller?.reloadSession;
  const state = useMemo<EditorSessionState | null>(() => retry && reload ? {
    unsavedInput: status.unsavedInput, pending: status.pending, uncertain: status.uncertain, uncertainChecked: status.uncertainChecked,
    readOnly, blocker, retry, reload,
  } : null, [blocker, readOnly, reload, retry, status.pending, status.uncertain, status.uncertainChecked, status.unsavedInput]);
  return <EditorReportContext.Provider value={controller?.reportApi ?? null}>
    <EditorSessionStateContext.Provider value={state}>{children}</EditorSessionStateContext.Provider>
  </EditorReportContext.Provider>;
}

/**
 * Small modal confirmation for transitions requested from outside the editor (D3).
 * The inline confirmation inside the editor (Cancel, ×, Escape) keeps today's wording.
 */
export function EditorGuardDialog() {
  const controller = useContext(EditorGuardContext);
  const prompt = controller?.prompt;
  if (!controller || !prompt) return null;
  const dialog = <GuardDialog key={prompt.kind} controller={controller} prompt={prompt} />;
  // A top-level modal closes auto popovers. Keep their input mounted by placing
  // the prompt inside the popover it protects.
  const popover = prompt.navigationForms?.filter(form => form.hasAttribute("popover") && form.matches(":popover-open")).at(-1);
  return popover ? createPortal(dialog, popover) : dialog;
}

function GuardDialog({ controller, prompt }: { controller: AnyController; prompt: GuardPrompt }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId(), messageId = useId();
  const reloading = prompt.phase === "reloading";
  const copy = guardCopy(prompt.kind, prompt.phase, prompt.busyReason);
  const actions = guardActions(prompt.kind, prompt.phase);
  const dismiss = () => {
    if (reloading) return;
    controller.keepEditing();
  };
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) {dialog.showModal();recordAction("dialog.opened");}
    dialog?.querySelector<HTMLButtonElement>("[data-autofocus]")?.focus();
    return () => {
      dialog?.close();
      // Keep editing moves focus back into the editor; otherwise return it to the requester.
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        if (opener?.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true });
      });
    };
  }, []);
  useEffect(() => {
    // A phase change can remove or disable the focused button; keep focus in the dialog.
    const dialog = ref.current, active = document.activeElement;
    if (!dialog || (active instanceof HTMLButtonElement && dialog.contains(active) && !active.disabled)) return;
    dialog.querySelector<HTMLButtonElement>("[data-autofocus]:not(:disabled)")?.focus();
  }, [prompt.phase]);
  const run = (action: GuardAction) => {
    if (action === "keep" || action === "close") controller.keepEditing();
    else if (action === "discard" || action === "leave" || action === "continue") controller.continueTransition();
    else if (action === "retry") controller.retryFromPrompt();
    else void controller.reloadFromPrompt();
  };
  const focused = actions.includes("keep") ? "keep" : actions[0];
  const primary = actions.includes("retry") ? "retry" : focused;
  return <dialog ref={ref} className="backup-dialog editor-guard-dialog" aria-labelledby={titleId} aria-describedby={messageId}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <div className="backup-dialog-body"><h2 id={titleId}>{copy.title}</h2><p id={messageId}>{copy.message}</p>
      {prompt.error ? <p role="alert">{prompt.error}</p> : null}
      <span className="sr-only" role="status">{reloading ? "Reloading the saved project…" : ""}</span></div>
    <footer>{actions.map(action => <button key={action} type="button" data-autofocus={action === focused ? "" : undefined}
      className={`tool-button${action === primary ? " primary-action" : ""}${action === "discard" || action === "leave" ? " danger-action" : ""}`}
      disabled={reloading} onClick={() => run(action)}>{guardActionLabel(action, prompt.phase, reloading)}</button>)}</footer>
  </dialog>;
}
