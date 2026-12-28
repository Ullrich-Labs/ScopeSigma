"use client";

import type { EditingMutationResult } from "@/contracts/editing";
import type { ScopeWorkspace } from "@/contracts/scope-workspace";
import type { EditingTarget, EditorEndReason, SavedContext } from "@/features/editing/editing-workbench";
import { useEditorSessionController } from "@/features/editing/editor-session";
import { createEndedSessionTracker } from "@/features/editing/session-end-tracker";
import { useDetailsPaneLayout } from "@/features/scope/details-pane";
import type { DetailsTab, PaneRequest } from "@/features/scope/item-details";
import { interactionStamp } from "@/features/shell/user-interaction";
import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { focusAfterEditor } from "./workspace-focus";
import { editorLauncher, type EditorLauncher } from "./focus-return";
import { defaultView, type ViewState } from "./workspace-view-state";

type ProjectPaneRequest = (PaneRequest & { projectId: string; itemId: string }) | null;
type RetireFocus = { projectId: string; seq: number; targetId: string | null } | null;

export function useWorkspaceEditorCoordination({ editor, pane, projectId, activeView, editorsReady, copyReady, editMode, workspace, updateView, setViews, setSaveNotice, setSavedSequences, setPaneRequest, retireCounterRef, setRetireFocus }: {
  editor: ReturnType<typeof useEditorSessionController<EditingTarget>>;
  pane: ReturnType<typeof useDetailsPaneLayout>["pane"];
  projectId: string | null; activeView: ViewState; editorsReady: boolean; copyReady: boolean; editMode: boolean;
  workspace: { data: ScopeWorkspace | undefined };
  updateView: (update: (view: ViewState) => ViewState) => void;
  setViews: Dispatch<SetStateAction<Record<string, ViewState>>>;
  setSaveNotice: Dispatch<SetStateAction<string | null>>;
  setSavedSequences: Dispatch<SetStateAction<Record<string, number>>>;
  setPaneRequest: Dispatch<SetStateAction<ProjectPaneRequest>>;
  retireCounterRef: RefObject<number>;
  setRetireFocus: Dispatch<SetStateAction<RetireFocus>>;
}) {
  // Where an editor session was launched from, so Cancel can return there (ADR-075 §3.5, §5.3).
  // `pane` is the pane state before the session: open, and presented (shown in the full-width view) — R2 review 3.
  const launch = useRef<(EditorLauncher & { sessionId: string | null; pane: { open: boolean; presented: boolean } }) | null>(null);
  // The details tab last shown per item, so an editor returns to it after Cancel or a save (ADR-075 §4.10).
  const paneTab = useRef<{ projectId: string; itemId: string; tab: DetailsTab } | null>(null);
  const recordPaneTab = useCallback((itemId: string, tab: DetailsTab) => { if (projectId) paneTab.current = { projectId, itemId, tab }; }, [projectId]);
  const rememberedTab = (itemId: string) => paneTab.current?.projectId === projectId && paneTab.current.itemId === itemId ? paneTab.current.tab : undefined;
  const editItem = (target: EditingTarget, from = editorLauncher()) => {
    if (target.kind !== "template-library" && (target.kind === "copy" ? !copyReady : !editorsReady)) return;
    // An editor that replaces its parent editor (phase list → phase editor) keeps the parent's launcher.
    const replacing = editor.session !== null && launch.current !== null && !!from.element?.closest("dialog, .pane-editor");
    editor.guard(() => {
      setSaveNotice(null);
      if (!replacing) launch.current = { ...from, sessionId: null, pane: { open: pane.open, presented: pane.presented } };
      editor.start(target);
      if (launch.current) launch.current.sessionId = editor.activeSessionId();
    });
  };
  // A late completion of an earlier session never ends or disturbs a newer one. After its own Cancel (or a chooser
  // choice) the pane returns to its prior state with focus on the launcher; the pane's × closes the pane; "Back to
  // grid" leaves the full-width view (ADR-075 §3.5, §4.5, §5.3).
  // Every session end restores the pane visibility from before the session (ADR-075 §3.5), whichever path ended
  // it (own Cancel, a continued guard into Plan, Baselines or Calculators, a profile change). It runs before any continuation, so
  // a continuation that shows the pane (a row) still wins; a save keeps the pane open on the saved item.
  // A closed pane closes again; an open pane that was not shown in the full-width view (a narrow window) leaves that
  // view with "Back to grid" semantics, so it is still open (docked) once the window is wide again (R2 review 3).
  const keepPaneForSave = useRef(false);
  // The session the last end listener call ended; a guarded close continues after the guard ended it (R2 review 1).
  // The record expires after the current task, so end paths that never reach `endEditing` leave nothing behind (R3 d).
  const [endedSessions] = useState(createEndedSessionTracker);
  const setEndListener = editor.setEndListener, hidePane = pane.hide, backPane = pane.back;
  const restorePane = useCallback((prior: { open: boolean; presented: boolean }) => {
    if (!prior.open) hidePane(); else if (!prior.presented) backPane();
  }, [hidePane, backPane]);
  useEffect(() => {
    setEndListener(sessionId => {
      endedSessions.record(sessionId);
      const from = launch.current;
      if (!keepPaneForSave.current && from?.sessionId === sessionId) restorePane(from.pane);
    });
    return () => setEndListener(null);
  }, [setEndListener, restorePane, endedSessions]);
  // A queued close after a successful retirement selects the surviving ancestor before it runs (ADR-075 §4.10): the
  // close then targets that ancestor, not the retired item, for the pane request and focus (slice 11 review 1).
  const selectionAfterSave = useRef<{ id: string | null } | null>(null);
  const returnToPrior = (reason: Exclude<EditorEndReason, "saved">) => {
    const from = launch.current;
    launch.current = null;
    const selectedId = selectionAfterSave.current ? selectionAfterSave.current.id : activeView.selectedId;
    if (selectedId) setPaneRequest(previous => ({ projectId: projectId!, itemId: selectedId, seq: (previous?.seq ?? 0) + 1, tab: rememberedTab(selectedId), focusTab: false }));
    if (reason === "close") pane.hide(true);
    else if (reason === "back") pane.back();
    focusAfterEditor(reason === "cancel" ? from : null, selectedId);
  };
  const endEditing = (sessionId: string, reason: EditorEndReason) => {
    const session = editor.session?.id === sessionId ? editor.session : null;
    // The phase editor's own Cancel (or Escape) returns to the phase list it was opened from, with focus on the
    // launching Edit or Add phase button (ADR-075 §4.10, §5.3). The list keeps the Phases launcher for its own Close.
    // A read-only draft (Edit ended by a profile change, ADR-075 §4.9) only discards.
    const backToList = reason === "cancel" && session?.target.kind === "phase" && !session.readOnly && latest.current.editMode;
    // The pane's × or Back to grid requested while this save ran is queued in the editor guard. When the save
    // succeeds, that close still applies, once, after the save ended the session; it replaces the post-save navigation
    // (Calculation tab, phase list, saved item), so the save reports as not owning the pane (R3 follow-up a).
    const queued = reason === "saved" ? editor.takeQueued(sessionId) : null;
    const leavingAfterSave = reason === "saved" && editor.resumeAfterSave(sessionId);
    // A save decides what the pane shows in `savedEdit`; a return to the phase list keeps the pane too. A queued close
    // restores the prior pane state first, like any other continued guard.
    keepPaneForSave.current = (reason === "saved" && !queued) || backToList;
    const ended = editor.end(sessionId);
    keepPaneForSave.current = false;
    if (queued && ended) {
      // Retirement keeps its selection cleanup on the queued path: the nearest surviving ancestor is selected (a
      // top-level retirement clears the selection) and the close returns focus there, never to the removed row.
      if (session?.target.kind === "retire") {
        const retiredId = session.target.id;
        const ancestor = latest.current.workspace?.items.find(item => item.id === retiredId)?.parentId ?? null;
        updateView(view => ({ ...view, selectedId: ancestor }));
        selectionAfterSave.current = { id: ancestor };
      }
      try { queued(); } finally { selectionAfterSave.current = null; }
      endedSessions.consume(sessionId);
      return false;
    }
    // The pane's × or Back to grid requested while a save or preview ran waits in the editor guard. Its Continue (or
    // Discard and continue) ends the session first and then runs this close: the accepted pane transition still
    // applies, once, for that just-ended session (R2 review 1). A late call for any other session changes nothing.
    const justEnded = endedSessions.consume(sessionId);
    const continued = !ended && reason !== "saved" && justEnded && editor.activeSessionId() === null;
    if (!ended && !continued) return false;
    if (reason === "saved") return !leavingAfterSave;
    setSaveNotice(null);
    if (backToList && session?.target.kind === "phase") { startPhaseList(session.target.id ?? "add"); return true; }
    returnToPrior(reason);
    return true;
  };
  /** The phase list again after a phase save or the phase editor's Cancel; it inherits the Phases launch (§3.5, §5.3). */
  const startPhaseList = (focus: string) => {
    editor.start({ kind: "phases", focus });
    if (launch.current) launch.current.sessionId = editor.activeSessionId();
  };
  // The current project and its scope, read by late save completions whose closures are older (R1 follow-up e).
  const latest = useRef({ projectId, workspace: workspace.data, editMode });
  useEffect(() => { latest.current = { projectId, workspace: workspace.data, editMode }; });
  const savedEdit = (result: EditingMutationResult, context: SavedContext) => {
    const { projectId: savedProject, projectName, kind, owned, continuing, itemId } = context;
    setSavedSequences(current => ({ ...current, [savedProject]: Math.max(current[savedProject] ?? 0, result.committedSequence) }));
    const here = latest.current.projectId === savedProject;
    // A late completion names its project; it never re-activates Edit or moves this view (ADR-075 §4.9, §4.10).
    setSaveNotice(here ? "Saved." : `Saved in ${projectName}.`);
    if (!owned || !here || continuing || editor.activeSessionId() !== null) return;
    const update = (change: (view: ViewState) => ViewState) => setViews(current => ({ ...current, [savedProject]: change(current[savedProject] ?? defaultView) }));
    // An estimate save returns to its work package on the Calculation tab, with focus on that tab (ADR-075 §4.10).
    // At a compact width this also leaves the D1 full-width view: the viewing activity fits beside the grid again.
    if (kind === "estimate" && itemId) {
      launch.current = null;
      update(view => ({ ...view, selectedId: itemId }));
      // Stamped once, outside the state updater: the stamp starts its own first-frame boundary.
      const requestedAt = interactionStamp();
      setPaneRequest(previous => ({ projectId: savedProject, itemId, seq: (previous?.seq ?? 0) + 1, tab: "Calculation", focusTab: true, requestedAt }));
      return;
    }
    // The phase list keeps the Phases launcher. Focus the saved phase, or Add phase after removal.
    if (kind === "phase" && latest.current.editMode) { startPhaseList(context.phaseListFocus ?? result.entityId); return; }
    // Other saves (a Change Set from the bar, setup) return to the prior pane state like Cancel.
    if (result.entityType !== "SCOPE_ITEM") { if (launch.current) restorePane(launch.current.pane); returnToPrior("cancel"); return; }
    launch.current = null;
    // The pane stays open on the saved item, on its details tab; a new item opens on Overview (ADR-075 §4.10).
    // A retirement selects the nearest surviving ancestor; a top-level retirement clears the selection.
    if (kind === "retire") {
      const ancestor = latest.current.workspace?.items.find(item => item.id === result.entityId)?.parentId ?? null;
      update(view => ({ ...view, selectedId: ancestor }));
      retireCounterRef.current += 1;
      setRetireFocus({ projectId: savedProject, seq: retireCounterRef.current, targetId: ancestor });
      return;
    }
    update(view => ({ ...view, selectedId: result.entityId }));
    if (kind === "scope" || kind === "create-scope") {
      const requestedAt = interactionStamp();
      setPaneRequest(previous => ({ projectId: savedProject, itemId: result.entityId, seq: (previous?.seq ?? 0) + 1,
        tab: kind === "scope" ? rememberedTab(result.entityId) : "Overview", focusTab: true, requestedAt }));
    }
  };
  return { recordPaneTab, editItem, endEditing, savedEdit };
}
