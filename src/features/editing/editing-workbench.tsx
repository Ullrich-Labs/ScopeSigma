"use client";

import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { ChevronDown, ListTree, Plus, Settings2 } from "lucide-react";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type { EditingMutationResult, EditingPhase, EditingScopeItem, EditingSnapshot } from "@/contracts/editing";
import { useWorkspaceSaveCompletion, EditorSessionScope, useEditorGuard, type EditorSession } from "@/features/editing/editor-session";
import { ChangeSetChooser, changeSetName } from "@/features/editing/change-set-chooser";
import { PaneEditorProvider, type EditorCloseRequest } from "@/features/editing/editor-modal";
import { DetailsPaneFrame, DetailsPaneMessage, DetailsPanePortal, useDetailsPane } from "@/features/scope/details-pane";
import type { PaneActivity } from "@/features/scope/details-pane-layout";
import { EditingBarChangeSet, ToolbarEditCommands } from "@/features/shell/shell-slots";
import { AppMenu, MenuItem } from "@/features/shell/app-menu";
import { useShortcuts } from "@/features/help/shortcuts-preference";
import { shortcutHints, shortcuts, type ShortcutId } from "@/features/shell/shortcuts";
import { useShortcutActions } from "@/features/shell/use-shortcuts";
import { ScopeEditor } from "@/features/editing/scope-editor";
import { EstimateEditor } from "@/features/editing/estimate-editor";
import { PhaseEditor, PhaseList } from "@/features/editing/phase-editor";
import { ProjectSetupEditor } from "@/features/setup/project-setup-editor";
import { RetirementEditor } from "@/features/editing/retirement-editor";
import type { ScopeNodeType } from "@/shared/enumerations";

const JiraLoggedEffortDialog = dynamic(() => import("@/features/projects/jira-logged-effort-dialog").then(module => module.JiraLoggedEffortDialog));
const CloseWeekDialog = dynamic(() => import("@/features/progress/close-week-dialog").then(module => module.CloseWeekDialog));

export type EditingTarget = import("@/features/calculators/configured-calculator-editor").CalculatorTarget | { kind: "scope" | "estimate" | "retire"; id: string }
  | { kind: "copy"; id: string; projectId: string; title: string; nodeType: ScopeNodeType }
  | { kind: "template-library" | "template-setting" }
  | { kind: "create-scope"; nodeType: ScopeNodeType; parentId?: string }
  | { kind: "change-set" | "setup" | "jira-logged-effort" | "close-week" } | { kind: "phase"; id?: string }
  /** The project phase list; `focus` names the control that gets focus on return (a phase ID, or "add"). */
  | { kind: "phases"; focus?: string };

/**
 * How a session ended: its own Cancel or a chooser choice (back to the prior pane state), the pane's ×, "Back to grid"
 * in the full-width view, or a save (the host then decides what the pane shows).
 */
export type EditorEndReason = "cancel" | "close" | "back" | "saved";
export interface SavedContext {
  /** The ended session's target kind, so the host can choose what the pane shows after the save. */
  kind: EditingTarget["kind"] | undefined;
  /** The project the save belongs to; a late completion may arrive after a project switch. */
  projectId: string; projectName: string;
  /** The saving session still owned the editor when the save finished (ADR-075 §4.10, R1 follow-up). */
  owned: boolean;
  /** A Change Set created in the chooser for an edit action: the session continues with that action. */
  continuing: boolean;
  /** The scope item the session edited (item, estimate and retirement editors), so an estimate save can return to it. */
  itemId?: string;
  /** The phase list control to focus when the phase editor completes. */
  phaseListFocus?: string;
}

/** The pane activity a hosted session occupies (ADR-075 §3.6): the estimate editor's 720 px column or the wide editors. */
export type HostedActivity = { sessionId: string; activity: Extract<PaneActivity, "estimate" | "wide"> };

const actionLabels: Record<EditingTarget["kind"], string> = {
  scope: "Edit item", estimate: "Edit estimate", retire: "Retire item", "create-scope": "Add item", "change-set": "",
  "jira-logged-effort": "Read logged effort from Jira", "close-week": "Close a week by hand", calculator: "Edit calculator", "template-library": "Template library", "template-setting": "Project template setting", copy: "Copy to another project", phases: "Phases", setup: "Project setup", phase: "Edit phase",
};
function actionLabel(target: EditingTarget, item: EditingScopeItem | undefined) {
  if (target.kind === "create-scope") return target.nodeType === "GROUP" ? "Add group" : "Add work package";
  if (target.kind === "estimate" && item && !item.estimate) return "Create estimate";
  return actionLabels[target.kind];
}
/**
 * Editors hosted in the details pane (D-137 slices 8–10): the Change Set chooser, the item editor, the estimate
 * editor, the phase list and phase editor, and the retirement review. Project setup stays a guarded modal write.
 */
const paneKinds = new Set<EditingTarget["kind"]>(["scope", "create-scope", "change-set", "estimate", "phases", "phase", "retire"]);

/** What a session captured when it started: its Change Set and the target revision it edits. */
type Captured = { sessionId: string; changeSetId: string; item?: EditingScopeItem; phase?: EditingPhase };

export function EditingWorkbench({ projectId, active, query, editorsReady, selectedId, session, activeSessionId, onTarget, onEnd, onSaved, onPaneHosted }: {
  projectId: string; active: boolean; query: UseQueryResult<EditingSnapshot, Error>; editorsReady: boolean; selectedId: string | null;
  session: EditorSession<EditingTarget> | null;
  /** The active session ID at call time (late completions compare against it, never against a stale closure). */
  activeSessionId: () => string | null;
  /** Leave or replace the current editor (guarded by the caller). */
  onTarget: (target: EditingTarget) => void;
  /** End this session after its own Cancel, the pane's × or "Back to grid"; a late call ends only its own session. Returns whether it ended it. */
  onEnd: (sessionId: string, reason: EditorEndReason) => boolean;
  /** A save finished. `owned` is false for a late completion whose session no longer owns the editor. */
  onSaved: (result: EditingMutationResult, context: SavedContext) => void;
  /** The session whose activity the details pane hosts (chooser, item or estimate editor) and its width, or null. Reported before paint. */
  onPaneHosted: (hosted: HostedActivity | null) => void;
}) {
  const client = useQueryClient();
  const pane = useDetailsPane();
  const guard = useEditorGuard();
  const resumeAfterSave = useWorkspaceSaveCompletion();
  const [chosenChangeSet, setChosenChangeSet] = useState("");
  const [captured, setCaptured] = useState<Captured | null>(null);
  // The session whose chooser picked or created a Change Set and now waits for current editing information.
  const [resuming, setResuming] = useState<string | null>(null);
  const nameId = useId();
  const paneRequest = useRef<EditorCloseRequest | null>(null);
  // The frame request being handled, so a busy close knows whether it was × or Back to grid (R3 follow-up a).
  const frameReason = useRef<EditorEndReason | null>(null);
  const registerPaneRequest = useCallback((request: EditorCloseRequest) => {
    paneRequest.current = request;
    return () => { if (paneRequest.current === request) paneRequest.current = null; };
  }, []);
  const snapshot = query.data;
  const shortcutsOn = useShortcuts();
  const selected = snapshot?.items.find(item => item.id === selectedId);
  const root = snapshot?.items.find(candidate => candidate.values.parentScopeItemId === null && candidate.values.nodeType === "GROUP");
  const addParent = !selected ? undefined : selected.values.nodeType === "GROUP" ? selected
    : snapshot?.items.find(candidate => candidate.id === selected.values.parentScopeItemId);
  const addGroup = () => onTarget({ kind: "create-scope", nodeType: "GROUP", ...addParent ? { parentId: selected!.id } : {} });
  const addWorkPackage = () => onTarget({ kind: "create-scope", nodeType: "WORK_PACKAGE", ...addParent ? { parentId: selected!.id } : {} });
  const addRootGroup = () => onTarget({ kind: "create-scope", nodeType: "GROUP" });
  const addRootWorkPackage = () => onTarget({ kind: "create-scope", nodeType: "WORK_PACKAGE" });
  useShortcutActions({ group: addGroup, "root-group": addRootGroup, "work-package": addWorkPackage, "root-work-package": addRootWorkPackage,
    estimate: () => onTarget({ kind: "estimate", id: selected!.id }), item: () => onTarget({ kind: "scope", id: selected!.id }) },
    { editing: active, editorsReady, projectActive: snapshot?.project.status === "ACTIVE", selection: selected?.values.nodeType,
      hasAddParent: !!addParent, hasRootGroup: !!root });
  const hint = (id: ShortcutId) => shortcutsOn ? <kbd className="shortcut-hint" aria-hidden="true">{shortcuts.find(shortcut => shortcut.id === id)!.hint}</kbd> : null;
  const changeSetId = snapshot?.changeSets.some(change => change.id === chosenChangeSet) ? chosenChangeSet : "";
  const target = session?.target ?? null;
  // Capture the Change Set and target revision once per session. Background refreshes
  // never replace them, so a removed target keeps its open proposal (ADR-075 4.2).
  // A session started before any Change Set was chosen picks up the chooser's choice once
  // editing information is current (the existing freshness gate, ADR-075 §3.5).
  if (snapshot && session && (captured?.sessionId !== session.id || (!captured.changeSetId && changeSetId && editorsReady))) {
    const fresh = captured?.sessionId !== session.id;
    // The phase list is an inspection activity with no base revision: it keeps the chosen Change Set while editing
    // information refreshes (after a phase save or the phase editor's Cancel) and gates Add/Edit on freshness itself.
    const inspection = session.target.kind === "phases";
    setCaptured({ sessionId: session.id, changeSetId: fresh && !editorsReady && !inspection ? "" : changeSetId,
      item: fresh ? "id" in session.target ? snapshot.items.find(item => item.id === (session.target as { id?: string }).id) : undefined : captured.item,
      phase: fresh ? session.target.kind === "phase" ? snapshot.phases.find(phase => phase.id === (session.target as { id?: string }).id && phase.isCurrent) : undefined : captured.phase });
  }
  const current = session && captured?.sessionId === session.id ? captured : null;
  const sessionChangeSet = current?.changeSetId ?? "";
  // An edit action without a chosen Change Set opens the chooser first (ADR-075 §3.5, §3.10).
  const choosing = !!current && (target?.kind === "change-set" || !sessionChangeSet);
  const paneHosted = !!current && (choosing || paneKinds.has(target!.kind));
  const hostedId = paneHosted ? current!.sessionId : null;
  // The estimate editor keeps its D-134 720 px column (D1); the chooser, the item, phase and retirement editors and the
  // phase list use the wide activity (ADR-075 §3.6).
  const hostedActivity = !choosing && target?.kind === "estimate" ? "estimate" : "wide";
  useLayoutEffect(() => { onPaneHosted(hostedId ? { sessionId: hostedId, activity: hostedActivity } : null); }, [hostedId, hostedActivity, onPaneHosted]);
  useLayoutEffect(() => () => onPaneHosted(null), [onPaneHosted]);
  // Every explicitly started pane activity shows the pane and marks it presented, also when it is already visible,
  // so a later narrow window (full-width view) keeps the editor instead of unmounting its draft (ADR-075 §3.5, §3.9).
  const showPane = pane.show, paneVisible = pane.visible;
  const shownFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!hostedId || (shownFor.current === hostedId && paneVisible)) return;
    shownFor.current = hostedId;
    showPane();
  }, [hostedId, paneVisible, showPane]);
  // A chooser that waits for a chosen or created Change Set stops waiting when that Change Set is no longer offered
  // once editing information is current (closed or ineligible elsewhere); it then shows why.
  const [lostChoice, setLostChoice] = useState<string | null>(null);
  if (snapshot && resuming && resuming === session?.id && editorsReady && chosenChangeSet && !snapshot.changeSets.some(change => change.id === chosenChangeSet)) {
    setResuming(null); setLostChoice(resuming);
  }
  // A read-only session (Edit ended by a profile change) keeps its editor visible.
  if (!active && !session) return null;
  if (query.isPending) return <div className="editing-toolbar" role="status">Loading editing data…</div>;
  // A failed background read must not unmount an editor's draft, original base,
  // or mutation state. Only an initial failure needs the standalone error view.
  if (query.isError && !query.data) return <div className="editing-toolbar"><p role="alert">{query.error.message}</p><button className="tool-button" onClick={() => void query.refetch()}>Retry editing</button></div>;
  if (!snapshot) return null;
  const item = current?.item;
  const phase = current?.phase;
  // Edit commands need current editing information; without a chosen Change Set they open the chooser first.
  const enabled = editorsReady && snapshot.project.status === "ACTIVE";
  // Add ▾ (ADR-075 §2): "under selection" adds to the selected group, or to the selected work package's group;
  // "top level" adds directly under the single root group, or creates the root group when none exists (MULTIPLE_ROOTS);
  // a work package cannot be the root (ROOT_NOT_GROUP), so "Work package at top level" waits for a root group.
  // ScopeEditor resolves the same parent from the target's parentId.
  const rootLabel = root ? `${root.values.outlineCode ? `${root.values.outlineCode} ` : ""}${root.values.title}` : "";
  const sessionId = session?.id ?? "";
  const close = () => { onEnd(sessionId, "cancel"); };
  // Known reasons a save is invalid now, derived from the current editing snapshot
  // rather than the captured target. They show inside the editor and block its save;
  // the proposal is kept (ADR-075 4.2).
  const targetId = target && "id" in target ? target.id : undefined;
  const changeSetGone = !!sessionChangeSet && target?.kind !== "change-set" && !snapshot.changeSets.some(change => change.id === sessionChangeSet);
  const targetGone = targetId !== undefined && (target?.kind === "phase"
    ? !snapshot.phases.some(row => row.id === targetId && row.isCurrent) : !snapshot.items.some(row => row.id === targetId));
  const blocker = changeSetGone ? "The Change Set this editor uses is no longer available. Nothing was reassigned, and these edits cannot be saved. Copy what you need, cancel, then choose another Change Set."
    : targetGone ? `This ${target?.kind === "phase" ? "phase" : "item"} has been retired or removed, so these edits cannot be saved. Your edits are still shown here so you can copy them.` : null;
  const invalidate = () => {
    void client.invalidateQueries({ queryKey: ["editing", projectId] });
    void client.invalidateQueries({ queryKey: ["scope", projectId] });
    void client.invalidateQueries({ queryKey: ["plan", projectId] });
    void client.invalidateQueries({ queryKey: ["staffing", projectId] });
    void client.invalidateQueries({ queryKey: ["fte", projectId] });
    void client.invalidateQueries({ queryKey: ["scope-item", projectId] });
    void client.invalidateQueries({ queryKey: ["projects"] });
    void client.invalidateQueries({ queryKey: ["baseline-preflight", projectId] });
  };
  const project = { projectId, projectName: snapshot.project.name };
  const completed = (result: EditingMutationResult, phaseListFocus?: string) => {
    // Only a session that still owns the editor may move the selection or the pane (R1 follow-up e).
    const owned = onEnd(sessionId, "saved");
    if (target?.kind === "jira-logged-effort" || phaseListFocus === "add") void client.invalidateQueries({ queryKey: ["progress", projectId] });
    if (target?.kind === "jira-logged-effort" || target?.kind === "close-week") void client.invalidateQueries({ queryKey: ["weekly-hours", projectId] });
    onSaved(result, { kind: target?.kind, ...project, owned, continuing: false, itemId: target?.kind === "phase" ? undefined : targetId, phaseListFocus });
    invalidate();
  };
  // The chooser of an edit action: choosing or creating resumes that action once editing information is current.
  const chosen = (id: string) => {
    setChosenChangeSet(id); setLostChoice(null);
    if (target?.kind === "change-set") { onEnd(sessionId, "cancel"); return; }
    setResuming(sessionId);
  };
  // A creation that finishes after its session was replaced (or after a project switch) only reports and
  // refreshes: it never changes the working Change Set or resumes anything (R1 follow-up e, review 2026-11-06).
  const abandoned = (result: EditingMutationResult) => { onSaved(result, { kind: "change-set", ...project, owned: false, continuing: false }); invalidate(); };
  const created = (result: EditingMutationResult) => {
    if (activeSessionId() !== sessionId) { abandoned(result); return; }
    setChosenChangeSet(result.entityId); setLostChoice(null);
    if (target?.kind === "change-set") { completed(result); return; }
    resumeAfterSave?.(sessionId);
    setResuming(sessionId);
    onSaved(result, { kind: "change-set", ...project, owned: true, continuing: true });
    invalidate();
  };
  const frameEnd = (reason: EditorEndReason) => {
    const leave = () => { onEnd(sessionId, reason); };
    frameReason.current = reason;
    try { if (paneRequest.current) paneRequest.current(leave); else leave(); } finally { frameReason.current = null; }
  };
  // While a save runs, the pane's ×, Back to grid and Escape are not ignored: the guard says what is running and
  // continues (or asks about unsaved work) once it has finished (ADR-075 §4.7). × and Back to grid also continue after
  // a successful save: the save ends the editor, then the requested pane transition still applies (R3 follow-up a).
  // Escape is the editor's Cancel; a successful save already left the editor, so it adds nothing.
  const busyClose = (leave: () => void) => {
    const reason = frameReason.current;
    guard(leave, { afterSuccess: reason === "close" || reason === "back" ? reason : undefined });
  };
  const changeSet = snapshot.changeSets.find(change => change.id === changeSetId);
  const resumeLabel = target && target.kind !== "change-set" ? actionLabel(target, item) : undefined;
  const vocabulary = active ? {
    setupReady: enabled,
    onOpenSetup: () => onTarget({ kind: "setup" }),
    onSaved: (result: EditingMutationResult) => {
      const owned = activeSessionId() === sessionId;
      if (owned) resumeAfterSave?.(sessionId);
      onSaved(result, { kind: "setup", ...project, owned, continuing: true });
      invalidate();
    },
  } : undefined;
  const editorContent = <>
    {choosing ? <ChangeSetChooser key={sessionId} snapshot={snapshot} chosenId={changeSetId} resume={resumeLabel} waiting={resuming === sessionId}
      lost={lostChoice === sessionId}
      onChoose={chosen} onCreated={created} onAbandoned={abandoned} onCancel={close} /> : null}
    {!choosing && target?.kind === "create-scope" ? <ScopeEditor key={sessionId} snapshot={snapshot} nodeType={target.nodeType} parentId={target.parentId} changeSetId={sessionChangeSet} onClose={close} onSaved={completed} vocabulary={vocabulary} /> : null}
    {!choosing && target?.kind === "scope" && item ? <ScopeEditor key={sessionId} snapshot={snapshot} item={item} changeSetId={sessionChangeSet} onClose={close} onSaved={completed} vocabulary={vocabulary} /> : null}
    {!choosing && target?.kind === "estimate" && item ? <EstimateEditor key={sessionId} snapshot={snapshot} item={item} changeSetId={sessionChangeSet} onClose={close} onSaved={completed} /> : null}
    {!choosing && target?.kind === "jira-logged-effort" && current ? <JiraLoggedEffortDialog key={sessionId} projectId={projectId} changeSetId={sessionChangeSet} onClose={close} onSaved={completed} /> : null}
    {!choosing && target?.kind === "close-week" && current ? <CloseWeekDialog key={sessionId} projectId={projectId} onClose={close} onSaved={completed} /> : null}
    {!choosing && target?.kind === "setup" ? <ProjectSetupEditor key={sessionId} snapshot={snapshot} changeSetId={sessionChangeSet} onClose={close} onSaved={completed} /> : null}
    {!choosing && target?.kind === "phases" ? <PhaseList key={sessionId} snapshot={snapshot} ready={editorsReady} focus={target.focus} onClose={close} onCreate={() => onTarget({ kind: "phase" })} onEdit={id => onTarget({ kind: "phase", id })} /> : null}
    {!choosing && target?.kind === "phase" ? <PhaseEditor key={sessionId} snapshot={snapshot} phase={phase} changeSetId={sessionChangeSet} onClose={close} onSaved={completed} /> : null}
    {!choosing && target?.kind === "retire" && item ? <RetirementEditor key={sessionId} snapshot={snapshot} rootId={item.id} changeSetId={sessionChangeSet} onClose={close} onSaved={completed} /> : null}
  </>;
  const itemMissing = !!target && "id" in target && target.kind !== "phase" && !!current && !item;
  return <>
    {/* The amber editing bar under the tabs: "Editing as <name> · Change Set <code> · Change" (ADR-075 §2). Change
        opens the Change Set chooser in the details pane; it is a guarded path (ADR-075 §4.3). */}
    {active ? <EditingBarChangeSet><span className="editing-bar__change-set-name" id={nameId}>{changeSet
      ? <>Change Set <strong title={changeSet.internalReason}>{changeSetName(changeSet)}</strong></> : "Reason for change: none chosen yet"}</span>
      <button type="button" className="tool-button editing-bar__change" disabled={!editorsReady} aria-describedby={nameId}
        data-launcher="change-set" data-tour="change-set" onClick={() => onTarget({ kind: "change-set" })}>{changeSet ? "Change" : "Choose reason"}</button></EditingBarChangeSet> : null}
    {/* Edit commands in the grid toolbar (D-137 / ADR-075 §2). Item, estimate and retirement editing start from
        the item details footer (Edit item, Edit/Create estimate, Retire item), so the toolbar has no
        "selected item" commands. Add ▾, Phases and Project setup are guarded transitions (ADR-075 §4.3):
        `onTarget` runs through the caller's editor guard. Without a chosen Change Set they open the chooser first.
        Background read failures and editing freshness are in the shell message stack. */}
    {active ? <ToolbarEditCommands><div className="grid-toolbar__edit-commands" role="group" aria-label="Editing tools">
      <AppMenu label="Add" triggerLabel="Add" disabled={!enabled} className="add-menu" triggerClassName="tool-button"
        triggerContent={<><Plus size={14} aria-hidden="true" />Add<ChevronDown size={13} aria-hidden="true" /></>}>
        {addParent ? <>
          <MenuItem {...shortcutHints("group", shortcutsOn, "Group under selection")} onSelect={addGroup}><span className="add-menu__label">Group under selection{" "}<span className="add-menu__where">in {addParent.values.outlineCode ? `${addParent.values.outlineCode} ` : ""}{addParent.values.title}</span></span>{hint("group")}</MenuItem>
          <MenuItem {...shortcutHints("work-package", shortcutsOn, "Work package under selection")} onSelect={addWorkPackage}><span className="add-menu__label">Work package under selection{" "}<span className="add-menu__where">in {addParent.values.outlineCode ? `${addParent.values.outlineCode} ` : ""}{addParent.values.title}</span></span>{hint("work-package")}</MenuItem>
        </> : null}
        <MenuItem {...shortcutHints("root-group", shortcutsOn, "Group at top level")} onSelect={addRootGroup}><span className="add-menu__label">Group at top level{" "}<span className="add-menu__where">{root ? `in ${rootLabel}` : "as the project root"}</span></span>{hint("root-group")}</MenuItem>
        {/* The root must be a group (ROOT_NOT_GROUP), so a work package needs a root group first. */}
        <MenuItem {...shortcutHints("root-work-package", shortcutsOn, "Work package at top level")} disabled={!root} onSelect={addRootWorkPackage}><span className="add-menu__label">Work package at top level{" "}<span className="add-menu__where">{root ? `in ${rootLabel}` : "Create a root group first"}</span></span>{hint("root-work-package")}</MenuItem>
      </AppMenu>
      <button type="button" className="tool-button" disabled={!enabled} data-launcher="phases" onClick={() => onTarget({ kind: "phases" })}><ListTree size={14} aria-hidden="true" />Phases</button>
      <button type="button" className="tool-button" disabled={!enabled} onClick={() => onTarget({ kind: "setup" })}><Settings2 size={14} aria-hidden="true" />Project setup</button>
    </div></ToolbarEditCommands> : null}
    <EditorSessionScope blocker={blocker}>
      {/* The chooser, the item, estimate, phase and retirement editors and the phase list are details-pane activities
          (D-137 slices 8–10); the
          frame's ×, "Back to grid" and Escape use the editor's own close request (inline confirmation, ADR-075 §4.5). */}
      {paneHosted ? <DetailsPanePortal><DetailsPaneFrame onClose={() => frameEnd("close")} onBack={() => frameEnd("back")} onEscape={() => frameEnd("cancel")}>
        <PaneEditorProvider register={registerPaneRequest} onBusyClose={busyClose}>{itemMissing
          ? <DetailsPaneMessage title="Item no longer available" onClose={close}><p>This item was retired or removed. Refresh the project and pick another item.</p></DetailsPaneMessage>
          : editorContent}</PaneEditorProvider>
      </DetailsPaneFrame></DetailsPanePortal> : editorContent}
    </EditorSessionScope>
    {itemMissing && !paneHosted ? <p role="alert" className="editing-error">This item was retired or removed. Refresh the project and pick another item.</p> : null}
  </>;
}
