"use client";
import { useAuth } from "@/features/auth/auth-context";
import { ProjectTemplateDialog } from "@/features/projects/project-template-dialog";
import { useDatabaseRestart, useRestartDismissal } from "@/features/diagnostics/database-restart";
import { localTime, utcTime } from "@/features/diagnostics/diagnostics-format";
import { recordAction } from "@/features/diagnostics/capture";
import type { ScopeWorkspace, WorkspaceProject } from "@/contracts/scope-workspace";
import { NameDialog, useCurrentActor } from "@/features/attribution/your-name";
import { BaselinesScreen } from "@/features/baselines/baselines-screen";
import { loadEditing } from "@/features/editing/api";
import type { EditingTarget, HostedActivity } from "@/features/editing/editing-workbench";
import { EditorGuardDialog, EditorSessionScope, EditorSessionProvider, useEditorSessionController } from "@/features/editing/editor-session";
import { endsEdit } from "@/features/editing/editor-session-state";
import { ConfiguredCalculatorEditor } from "@/features/calculators/configured-calculator-editor";
import { CalculatorsScreen } from "@/features/calculators/calculators-screen";
import { StaffingScreen } from "@/features/staffing/staffing-screen";
import { ProjectHistoryScreen } from "@/features/history/project-history-screen";
import { emptyHistoryFilters } from "@/features/history/history-filters";
import { emptyStaffingSelection } from "@/features/staffing/staffing-query";
import { PlanScreen } from "@/features/plan/plan-screen";
import { ProgressScreen } from "@/features/progress/progress-screen";
import { projectActionIcons, ProjectSwitcher, type ProjectAction } from "@/features/projects/project-switcher";
import { useProjectVisibility } from "@/features/projects/project-visibility";
import { readWorkspace, WorkspaceRequestError } from "@/features/scope/api";
import { type GridOpen, type GridScroll } from "@/features/scope/daily-grid";
import { DetailsPaneProvider, useDetailsPaneLayout } from "@/features/scope/details-pane";
import type { PaneActivity } from "@/features/scope/details-pane-layout";
import { type PaneRequest } from "@/features/scope/item-details";
import { StatePanel } from "@/features/scope/state-panel";
import { CreateProjectDialog } from "@/features/setup/create-project-dialog";
import { AppBar, type ModeChoice } from "@/features/shell/app-bar";
import type { BugReportView } from "@/contracts/bug-report";
import { MessageAction, MessageBar, MessageLink } from "@/features/shell/message-bar";
import { MessageStack } from "@/features/shell/message-stack";
import { ShellSlotProvider, useShellSlots } from "@/features/shell/shell-slots";
import { StatusBar } from "@/features/shell/status-bar";
import { ShortcutsProvider } from "@/features/shell/use-shortcuts";
import { useRegionCycle } from "@/features/shell/use-region-cycle";
import { countLabel } from "@/shared/display-text";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { editorLauncher, type EditorLauncher } from "./focus-return";
import { LoadedWorkspace } from "./loaded-workspace";
import { isAutomaticProjectEntry, useWorkspaceHistory } from "./use-workspace-history";
import { showsScopeItem, type WorkspaceAddress } from "./workspace-address";
import { useWorkspaceEditorCoordination } from "./workspace-editor-coordination";
import { defaultView, type ViewState } from "./workspace-view-state";

const ProjectAccessPanel = dynamic(() => import("@/features/projects/project-access-panel").then(module => module.ProjectAccessPanel));

const CopyProjectDialog = dynamic(() => import("@/features/projects/copy-project-dialog").then(module => module.CopyProjectDialog));
const RefreshProjectDialog = dynamic(() => import("@/features/projects/refresh-project-dialog").then(module => module.RefreshProjectDialog));
const ImportProjectDialog = dynamic(() => import("@/features/projects/import-project-dialog").then(module => module.ImportProjectDialog));
const EditingWorkbench = dynamic(() => import("@/features/editing/editing-workbench").then(module => module.EditingWorkbench));

const bugReportViews = { daily: "Scope", review: "Estimates", baselines: "Baselines", plan: "Plan", progress: "Progress", calculators: "Calculators", staffing: "Staffing", history: "History" } as const satisfies Record<ViewState["mode"], BugReportView>;

export function ScopeWorkspaceScreen({ initialAddress, databaseConfigured, bugReportUrl = null, canDownloadBackup = true }: { initialAddress: WorkspaceAddress; databaseConfigured: boolean; bugReportUrl?: string | null; canDownloadBackup?: boolean }) {
  const client = useQueryClient();
  const { mode: signInMode } = useAuth();
  const entra = signInMode === "entra";
  const [shareProject, setShareProject] = useState<WorkspaceProject | null>(null);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const { at } = useDatabaseRestart();
  const { dismissed, dismiss } = useRestartDismissal();
  const restartVisible = !!at && dismissed !== at;
  const projects = useQuery({ queryKey: ["projects"], queryFn: ({ signal }) => readWorkspace<WorkspaceProject[]>("/api/projects", signal), enabled: databaseConfigured, ...(entra ? { staleTime: 0, refetchOnWindowFocus: true } : {}) });
  const [projectChoice, setProjectChoice] = useState<{ id: string; automatic: boolean } | null>(() =>
    initialAddress.projectId ? { id: initialAddress.projectId, automatic: isAutomaticProjectEntry(initialAddress.projectId) } : null);
  const setChosenProject = useCallback((id: string | null) => setProjectChoice(id ? { id, automatic: false } : null), []);
  const pinCurrentProject = useCallback((id: string | null) => {
    setProjectChoice(current => current?.id === id ? current : id ? { id, automatic: false } : null);
  }, []);
  const [views, setViews] = useState<Record<string, ViewState>>(() => initialAddress.projectId ? {
    [initialAddress.projectId]: { ...defaultView, mode: initialAddress.mode, selectedId: initialAddress.selectedId },
  } : {});
  const [unassignedMode, setUnassignedMode] = useState(initialAddress.projectId || initialAddress.mode === "daily" ? null : initialAddress.mode);
  const scrolls = useRef(new Map<string, GridScroll>());
  // The session whose activity the details pane hosts (Change Set chooser, item editor, estimate editor; D-137 slices
  // 8–9). It selects the activity width (estimate or wide, ADR-075 §3.6–3.7) and keeps the viewing content out of the
  // pane meanwhile.
  const [paneEditor, setPaneEditor] = useState<HostedActivity | null>(null);
  // The activity the Baselines tab shows in the pane (Baseline details: viewing; Contributions: wide; D-137 slice 13b).
  const [baselineActivity, setBaselineActivity] = useState<PaneActivity | null>(null);
  // The docked details pane (D-137 / ADR-075 §3). Selection lives in each project's view; the pane only shows it.
  const { pane, attachBody, attachHost } = useDetailsPaneLayout(paneEditor?.activity ?? baselineActivity ?? "view", initialAddress.selectedId !== null);
  useRegionCycle();
  const [paneRequest, setPaneRequest] = useState<(PaneRequest & { projectId: string; itemId: string }) | null>(null);
  const [retireFocus, setRetireFocus] = useState<{ projectId: string; seq: number; targetId: string | null } | null>(null);
  const retireCounter = useRef(0);
  const [editRequested, setEditMode] = useState(false);
  const browserActor = useCurrentActor();
  // One editor session for the workspace; every path that leaves or replaces it uses editor.guard (ADR-075 4.3).
  const editor = useEditorSessionController<EditingTarget>(browserActor?.actorKey ?? null);
  const guardDeparture = (intent: () => void) => editor.guard(intent, { navigation: true });
  const calculatorReload = useRef<(() => Promise<unknown>) | null>(null);
  const copyReload = useRef<(() => Promise<unknown>) | null>(null);
  const registerCopyReload = useCallback((reload: (() => Promise<unknown>) | null) => { copyReload.current = reload; }, []);
  const [profileDialog, setProfileDialog] = useState<"edit" | "profile" | "create-project" | "import-project" | null>(null);
  const [importProjectOpen, setImportProjectOpen] = useState(false);
  const openImportProject = () => editor.guard(() => {
    if (!browserActor) { setProfileDialog("import-project"); return; }
    pinCurrentProject(projectId); setEditingUsed(true); setEditMode(true); setImportProjectOpen(true); editor.end();
  });
  const [pendingChooser, setPendingChooser] = useState<string | null>(null);
  const [createProjectOpen, setCreateProjectOpen] = useState<"blank" | "template" | null>(null);
  const openProjectCreation = (kind: "blank" | "template") => editor.guard(() => {
    if (!browserActor) { setProfileDialog("create-project"); return; }
    pinCurrentProject(projectId); setEditingUsed(true); setEditMode(true); setCreateProjectOpen(kind); editor.end();
  });
  const openCreateProject = () => openProjectCreation("blank");
  const [refreshOpen, setRefreshOpen] = useState(false);
  const [editingUsed, setEditingUsed] = useState(false);
  const [savedSequences, setSavedSequences] = useState<Record<string, number>>({});
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const actorKey = browserActor?.actorKey ?? null;
  const [previousActorKey, setPreviousActorKey] = useState(actorKey);
  if (previousActorKey !== actorKey) {
    setPreviousActorKey(actorKey);
    // The session and every save are bound to their actor (ADR-075 4.1, 4.9). A lost or
    // changed profile ends Edit at once, also with no editor open. An editor with
    // unsaved work or an unresolved save stays open read-only; nothing is replayed under
    // another actor. A first-time name (no previous key) changes nothing.
    editor.actorChanged(actorKey);
    setPendingChooser(null);
    if (endsEdit(previousActorKey, actorKey)) {
      setEditMode(false);
      setCreateProjectOpen(null);
      setImportProjectOpen(false);
      setRefreshOpen(false);
    }
  }
  const endEditor = editor.end;
  const backToGrid = pane.back;
  const selectTourProject = useCallback(async (id: string, mode: "daily" | "baselines" = "daily") => {
    await client.invalidateQueries({ queryKey: ["projects"] });
    setViews(current => ({ ...current, [id]: { ...defaultView, mode } }));
    // An item address can open the full-width pane on reload. The tour's reset
    // clears the selection, so bring the grid back without writing preferences.
    backToGrid();
    setPendingChooser(null); setChosenProject(id); setEditMode(false); endEditor(); setSaveNotice(null);
  }, [client, backToGrid, endEditor, setSaveNotice, setPendingChooser, setChosenProject]);
  const firstVisibleProject = projects.data?.find(project => !project.hidden)?.id ?? null;
  const chosenProject = projects.data?.find(project => project.id === projectChoice?.id);
  // Keep the automatic choice through refetches. A vanished choice uses the same
  // not-found state as an explicit selection whose access was revoked.
  // While editing, keep the project until the user can leave through the editor guard.
  const replaceAutomaticChoice = entra && !editRequested && editor.session === null && projectChoice?.automatic && chosenProject?.hidden;
  if (entra && (replaceAutomaticChoice || (!projectChoice && firstVisibleProject))) {
    setProjectChoice(firstVisibleProject ? { id: firstVisibleProject, automatic: true } : null);
  }
  const removedProject = !!projectChoice && !!projects.data && !chosenProject;
  const projectId = replaceAutomaticChoice || !projectChoice ? firstVisibleProject : chosenProject?.id ?? null;
  const addressProjectId = replaceAutomaticChoice ? firstVisibleProject : projectChoice?.id ?? projectId;
  const workspace = useQuery({ queryKey: ["scope", projectId], queryFn: ({ signal }) => readWorkspace<ScopeWorkspace>(`/api/projects/${projectId}/scope`, signal), enabled: !!projectId, ...(entra ? { staleTime: 0, refetchOnWindowFocus: true } : {}) });
  const updateView = useCallback((update: (view: ViewState) => ViewState) => {
    if (projectId) setViews(current => ({ ...current, [projectId]: update(current[projectId] ?? defaultView) }));
  }, [projectId]);
  // Apply a projectless address to the first project that opens.
  if (addressProjectId && unassignedMode !== null) {
    setUnassignedMode(null);
    setViews(current => ({ ...current, [addressProjectId]: { ...current[addressProjectId] ?? defaultView, mode: unassignedMode } }));
  }
  const storedView = addressProjectId ? views[addressProjectId] ?? defaultView
    : unassignedMode === null ? defaultView : { ...defaultView, mode: unassignedMode };
  const activeView: ViewState = storedView;
  const addressView = storedView;
  const resetProjectContext = (changingProject: boolean) => {
    if (changingProject) updateView(view => ({ ...view, staffingSelection: undefined, staffingMeasure: undefined }));
    setPendingChooser(null);
    setEditMode(false);
    editor.end();
    setSaveNotice(null);
    setRefreshOpen(false);
  };
  useWorkspaceHistory({
    projectId: addressProjectId, mode: addressView.mode,
    selectedId: showsScopeItem(addressView.mode) ? addressView.selectedId : null,
  }, !projectChoice || !!projectChoice.automatic, guardDeparture, (address, automatic, addressChanged) => {
    const { projectId: restoredId, mode, selectedId } = address;
    if (restoredId !== projectChoice?.id || automatic !== !!projectChoice?.automatic) {
      setProjectChoice(restoredId ? { id: restoredId, automatic } : null);
    }
    if (!addressChanged) return;
    if (restoredId !== addressProjectId) {
      resetProjectContext(true);
    } else if (mode !== storedView.mode) setSaveNotice(null);
    if (restoredId) {
      setViews(current => {
        const view = current[restoredId] ?? defaultView;
        return { ...current, [restoredId]: { ...view, mode, selectedId: showsScopeItem(mode) ? selectedId : view.selectedId } };
      });
    } else setUnassignedMode(mode === "daily" ? null : mode);
    setPaneRequest(null);
    if (selectedId) pane.show();
    else if (showsScopeItem(mode)) pane.back();
  });
  // Views without editing pause the session without clearing the user’s Edit choice.
  const selectedProject = projectId ? projects.data?.find(project => project.id === projectId) : undefined;
  const viewer = selectedProject?.role === "VIEWER";
  const projectMissing = removedProject || workspace.error instanceof WorkspaceRequestError && workspace.error.code === "PROJECT_NOT_FOUND";
  const copyTargets = useMemo(() => (projects.data ?? []).filter(project =>
    project.role !== "VIEWER" && !project.hidden && project.status === "ACTIVE"),
  [projects.data]);
  const copyFromViewer = viewer && !!browserActor && !projectMissing && copyTargets.length > 0;
  const baselineView = activeView.mode === "baselines";
  const readOnlyView = activeView.mode === "plan" || activeView.mode === "progress" || activeView.mode === "staffing" || activeView.mode === "history";
  const canUseEditMode = !projectMissing && (!viewer || activeView.mode === "calculators");
  const editingActive = editRequested && browserActor !== null && !readOnlyView && canUseEditMode;
  const editMode = editingActive && !baselineView;
  const canStartEditing = !!projectId && !projectMissing && !viewer && selectedProject?.status === "ACTIVE";
  const canCloseWeekAgain = canStartEditing && editRequested && browserActor !== null;
  const [pendingLaunch, setPendingLaunch] = useState<{
    projectId: string; target: EditingTarget; from: EditorLauncher; mode: "daily" | "progress";
  } | null>(null);
  // An editor who already chose Edit can reclose a week over Progress with Scope's editing tools still paused.
  const editingForProgress = activeView.mode === "progress" && canCloseWeekAgain
    && (pendingLaunch?.mode === "progress" || editor.session?.target.kind === "close-week");
  const editingEnabled = editMode || editingForProgress;
  const refreshProjects = projects.refetch;
  useEffect(() => {
    if (projectMissing && projectId) void refreshProjects();
  }, [projectMissing, projectId, refreshProjects]);
  useEffect(() => { if(projectId) recordAction("project.selected",{projectId}); },[projectId]);
  useEffect(() => { const label = bugReportViews[activeView.mode]; if(label) recordAction("view.opened",{projectId:projectId??undefined,label}); },[activeView.mode,projectId]);
  // Hide/Unhide and Visibility history live in the project switcher (D-137; D-102/ADR-049 amended).
  const canHide = selectedProject?.role === undefined || selectedProject.role === "OWNER";
  const visibility = useProjectVisibility(selectedProject, editMode && canHide, pinCurrentProject);
  const editing = useQuery({ queryKey: ["editing", projectId], queryFn: ({ signal }) => loadEditing(projectId!, signal, viewer ? undefined : () => {
    void client.invalidateQueries({ queryKey: ["calculators"] });
  }), enabled: !!projectId && editingUsed && editingEnabled, staleTime: 0 });
  const editingFetches = useIsFetching({ queryKey: ["editing", projectId] });
  // Independent reads can straddle another writer's commit. Catch up the editing
  // cache without remounting open editors, whose drafts keep their original bases.
  const editingBehindWorkspace = editing.isSuccess && editing.data.sequence < (workspace.data?.sequence ?? 0);
  const refreshEditing = editingEnabled && editingBehindWorkspace && !editing.isFetching;
  useEffect(() => {
    if (refreshEditing) void client.invalidateQueries({ queryKey: ["editing", projectId] });
  }, [client, projectId, refreshEditing]);
  // Every entry point shares the same freshness gate, including pane actions.
  // A failed/stale post-save read must not reopen a form with the previous base revision.
  const editorsReady = editingEnabled && editing.isSuccess && !editing.isFetching && editingFetches === 0 && !editingBehindWorkspace
    && editing.data.sequence >= (projectId ? savedSequences[projectId] ?? 0 : 0);
  const scrollKey = `${projectId}/${activeView.mode}/${activeView.mode === "review" ? `${activeView.profile}/${activeView.reviewMode}` : ""}`;
  const restoreScroll = useCallback(() => scrolls.current.get(scrollKey) ?? { top: 0, left: 0 }, [scrollKey]);
  const saveScroll = useCallback((value: GridScroll) => { scrolls.current.set(scrollKey, value); }, [scrollKey]);
  // A click on a row, Enter on a row or a calculation cell opens the pane (ADR-075 §3.1). Enter moves focus to the
  // active pane tab; a pointer click keeps focus in the grid unless the full-width view hides the grid (§5.2).
  const openItem = (itemId: string, how: GridOpen = {}) => guardDeparture(() => {
    if (!projectId) return;
    updateView(view => ({ ...view, selectedId: itemId }));
    pane.show();
    setPaneRequest(previous => ({ projectId, itemId, seq: (previous?.seq ?? 0) + 1, tab: how.calculation ? "Calculation" : undefined,
      focusTab: !!how.keyboard || pane.fullWidth }));
  });
  // Progress and Project History can open a work package and focus its Details tab in Scope.
  const openItemInScope = (itemId: string, tab?: "History") => guardDeparture(() => {
    if (!projectId) return;
    updateView(view => ({ ...view, mode: "daily", selectedId: itemId }));
    pane.show();
    setPaneRequest(previous => ({ projectId, itemId, seq: (previous?.seq ?? 0) + 1, tab, focusTab: true }));
  });
  const consumeRetireFocus = useCallback((seq: number) => setRetireFocus(previous => previous?.seq === seq ? null : previous), []);
  const consumePaneRequest = useCallback((seq: number) => setPaneRequest(previous => previous && previous.seq === seq && (previous.focusTab || previous.tab)
    ? { ...previous, focusTab: false, tab: undefined } : previous), []);
  const { recordPaneTab, editItem, endEditing, savedEdit } = useWorkspaceEditorCoordination({ editor, pane, projectId, activeView, editorsReady, copyReady: editorsReady || copyFromViewer, editMode, workspace,
    updateView, setViews, setSaveNotice, setSavedSequences, setPaneRequest, retireCounterRef: retireCounter, setRetireFocus });
  const reloadAndCheck = () => {
    if (editor.session?.target.kind === "calculator" && calculatorReload.current) return calculatorReload.current();
    if ((editor.session?.target.kind === "copy" || editor.session?.target.kind === "template-library") && copyReload.current) return copyReload.current();
    return Promise.all([workspace.refetch({ throwOnError: true }), projects.refetch({ throwOnError: true }),
      client.invalidateQueries({ queryKey: ["editing", projectId] }), client.invalidateQueries({ queryKey: ["scope-item", projectId] })]);
  };
  const sessionKind = editor.session?.target.kind;
  const copySession = sessionKind === "copy" || sessionKind === "template-library" ? editor.session : null;
  const templateSettingSession = sessionKind === "template-setting" ? editor.session : null;
  const setReloader = editor.setReloader;
  useEffect(() => { setReloader(reloadAndCheck); });
  const { slots: shellSlots, setPinnedTarget, setErrorsTarget, setMessagesTarget, setStatusTarget, setChangeSetTarget } = useShellSlots();
  const editPaused = editRequested && browserActor !== null && readOnlyView && canUseEditMode;
  // Editing freshness (moved from the editing toolbar to the message stack). The editing toolbar
  // keeps its own initial loading and initial failure states. Refreshing and behind-the-save share
  // one persistent polite live region; a background read failure is an alert with Retry editing.
  const editingVisible = editMode && editingUsed && !!projectId && !!editing.data;
  const editingFailed = editingVisible && editing.isError;
  const editingStale = editingVisible && !editing.isError && !editorsReady;
  const editingRefreshing = editing.isFetching || editingBehindWorkspace;
  // The mode menu is disabled with a visible reason in read-only views and for archived projects (D-137).
  // Leaving Edit stays possible while Edit is active.
  const modeLoading = databaseConfigured && !projects.data && !projects.isError;
  const modeDisabledReason = modeLoading ? null
    : activeView.mode === "plan" ? "Plan is read-only"
    : activeView.mode === "progress" ? "Progress is read-only"
    : activeView.mode === "staffing" ? "Staffing is read-only"
    : activeView.mode === "history" ? "History is read-only"
    : activeView.mode === "calculators" ? null
    : editingActive ? null
    : !projectId ? "No project selected"
    : selectedProject?.status === "ARCHIVED" ? "Archived projects are read-only"
    : selectedProject?.status !== "ACTIVE" ? "This project is read-only" : null;
  // Project switcher actions that replace an editor use the same guard as project switching.
  const openRefresh = () => editor.guard(() => { setRefreshOpen(true); });
  const closeShare = useCallback(() => setShareProject(null), []);
  const ownerLost = useCallback((removed: boolean) => {
    if (!shareProject) return;
    setShareProject(null);
    setShareNotice(`You are no longer an Owner of ${shareProject.code}.`);
    if (removed) pinCurrentProject(shareProject.id);
    void client.invalidateQueries({ queryKey: ["projects"] });
    void client.invalidateQueries({ queryKey: ["scope", shareProject.id] });
  }, [client, shareProject, pinCurrentProject]);
  const canCreateProject = !!browserActor && (editMode || signInMode === "entra");
  const localProjectActionsPending = signInMode === "unprotected-local" && !editorsReady;
  const projectActions: ProjectAction[] | null = projects.isSuccess ? [
    { label: "Template library…", icon: projectActionIcons.library, onSelect: () => editItem({ kind: "template-library" }) },
    ...canCreateProject ? [
      { label: "New project…", icon: projectActionIcons.newProject, disabled: localProjectActionsPending, onSelect: openCreateProject },
      { label: "Import project…", icon: projectActionIcons.importProject, disabled: localProjectActionsPending, onSelect: openImportProject },
      ...entra && selectedProject?.role === "OWNER" ? [{ label: "Share project…", icon: projectActionIcons.share, onSelect: () => setShareProject(selectedProject) }] : [],
      { label: "New project from template…", icon: projectActionIcons.template, disabled: localProjectActionsPending, onSelect: () => openProjectCreation("template") },
    ] : [],
    ...editMode && canHide && selectedProject?.status === "ACTIVE" ? [{
      label: selectedProject.isTemplate ? "Remove from templates…" : "Mark as template…", icon: projectActionIcons.template,
      onSelect: () => editItem({ kind: "template-setting" }), disabled: !editorsReady,
    }] : [],
    ...editMode && !viewer && selectedProject?.status === "ACTIVE" ? [{ label: "Refresh from file…", icon: projectActionIcons.refresh, onSelect: openRefresh }] : [],
    ...editMode && canHide && selectedProject ? [selectedProject.hidden
      ? { label: "Unhide", icon: projectActionIcons.unhide, disabled: visibility.pending, onSelect: visibility.start }
      : { label: "Hide from project list…", icon: projectActionIcons.hide, disabled: visibility.pending, onSelect: visibility.start }] : [],
  ] : null;
  const chooseEditMode = (next: boolean) => {
    if (next !== editRequested) {
      recordAction("mode.switched", { label: next ? "Editing" : "Viewing", projectId: projectId ?? undefined });
    }
    setEditingUsed(true);
    setEditMode(next);
  };
  // Switching mode leaves an open editor, so it goes through the editor guard (ADR-075 §4.3).
  const selectMode = (next: ModeChoice) => {
    if (!canUseEditMode) return;
    setPendingChooser(null);
    if ((next === "edit") === editingActive) return;
    guardDeparture(() => {
      if (next === "edit" && !browserActor) { setProfileDialog("edit"); return; }
      if (next === "edit") pinCurrentProject(projectId);
      chooseEditMode(next === "edit"); editor.end(); setSaveNotice(null);
    });
  };
  // A next step from a read-only state (#767): Add first group in an empty project, Set phase dates in Plan. It shows
  // Scope, switches to Editing (asking for the name first when needed) and opens the target once the editors are
  // fresh. People who cannot edit the project get no such step.
  const startEditing = (target: EditingTarget, opener: HTMLButtonElement, mode: "daily" | "progress" = "daily") => guardDeparture(() => {
    if (!projectId || !canStartEditing || (mode === "progress" && !canCloseWeekAgain)) return;
    editor.end(); setSaveNotice(null); setPendingChooser(null);
    if (mode === "daily") updateView(view => ({ ...view, mode: "daily" }));
    pinCurrentProject(projectId);
    setPendingLaunch({ projectId, target, from: editorLauncher(opener), mode });
    if (mode === "progress") return;
    if (!browserActor) { setProfileDialog("edit"); return; }
    chooseEditMode(true);
  });
  // editItem is rebuilt on every render; the OW-2 launch reads the latest one without re-scheduling (release review).
  const editItemRef = useRef(editItem);
  useLayoutEffect(() => { editItemRef.current = editItem; });
  // OW-2: synchronize the fresh editing snapshot with the imperative chooser launch once the new project renders.
  useEffect(() => {
    if (!pendingChooser) return;
    const frame = requestAnimationFrame(() => {
      if (projectId !== pendingChooser || !editMode || !browserActor || editor.session !== null || createProjectOpen || importProjectOpen || refreshOpen || profileDialog !== null || editing.isError || selectedProject?.status !== "ACTIVE") { setPendingChooser(null); return; }
      if (!editorsReady) return;
      setPendingChooser(null);
      editItemRef.current({ kind: "change-set" });
      // editItem clears the previous notice; this notice must remain visible beside the chooser.
      setSaveNotice("Project created. To start editing, choose a Change Set (BOOTSTRAP · Create project is ready), then open Project setup.");
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingChooser, projectId, editMode, browserActor, editor.session, createProjectOpen, importProjectOpen, refreshOpen, profileDialog, editing.isError, selectedProject?.status, editorsReady]);
  // Open the pending target when its view and editing context are ready.
  useEffect(() => {
    if (!pendingLaunch || profileDialog === "edit") return;
    const frame = requestAnimationFrame(() => {
      if (pendingLaunch.projectId !== projectId || !editingEnabled || activeView.mode !== pendingLaunch.mode || editor.session !== null || createProjectOpen || importProjectOpen || refreshOpen || profileDialog !== null || editing.isError) { setPendingLaunch(null); return; }
      if (!editorsReady) return;
      setPendingLaunch(null);
      editItemRef.current(pendingLaunch.target, pendingLaunch.from);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingLaunch, projectId, editingEnabled, activeView.mode, editor.session, createProjectOpen, importProjectOpen, refreshOpen, profileDialog, editing.isError, editorsReady]);
  return <ShortcutsProvider editorOpen={editor.session !== null || createProjectOpen !== null || importProjectOpen || refreshOpen || shareProject !== null || profileDialog !== null}><EditorSessionProvider controller={editor}><DetailsPaneProvider pane={pane}><div className="app-shell">
    <AppBar databaseConfigured={databaseConfigured} actor={browserActor} onOpenProfile={() => setProfileDialog("profile")}
      canDownloadBackup={canDownloadBackup}
      mode={{ hidden: !canUseEditMode, state: editPaused ? "paused" : editingActive ? "editing" : "viewing", disabled: modeLoading || modeDisabledReason !== null, disabledReason: modeDisabledReason, onSelect: selectMode }}
      tour={{ projectId, onSelectProject: selectTourProject, guard: guardDeparture }} bugReports={{ url: bugReportUrl, view: bugReportViews[activeView.mode] }}
      projectSelector={<ProjectSwitcher projects={projects.data ?? []} selected={projectId} loading={projects.isPending && databaseConfigured} actions={projectActions}
        onSelect={id => guardDeparture(() => { resetProjectContext(id !== projectId); setChosenProject(id); })} />} />
    {shareProject ? <ProjectAccessPanel project={shareProject} onClose={closeShare} onOwnerLost={ownerLost} /> : null}
    {profileDialog ? <NameDialog initialProfile={browserActor} required={profileDialog !== "profile"} onClose={() => setProfileDialog(null)} onSaved={() => {
      if (profileDialog === "import-project") { pinCurrentProject(projectId); setEditingUsed(true); setEditMode(true); setImportProjectOpen(true); }
      if (profileDialog === "create-project") { pinCurrentProject(projectId); setEditingUsed(true); setEditMode(true); setCreateProjectOpen("blank"); }
      if (profileDialog === "edit") { pinCurrentProject(projectId); chooseEditMode(true); editor.end(); setSaveNotice(null); }
      setProfileDialog(null);
    }} /> : null}
    {importProjectOpen && canCreateProject ? <ImportProjectDialog onClose={() => setImportProjectOpen(false)} onImported={async id => {
      await projects.refetch({ throwOnError: true });
      if (!editor.resumeAfterSave()) setChosenProject(id);
      setImportProjectOpen(false); setEditMode(false); editor.end(); setSaveNotice("Project imported. Before manual edits, choose another Change Set or create one with a reason.");
    }} /> : null}
    {refreshOpen && editMode && browserActor && projectId ? <RefreshProjectDialog projectId={projectId} onClose={() => setRefreshOpen(false)} onRefreshed={async count => {
      await Promise.all([client.invalidateQueries({ queryKey: ["scope", projectId] }), client.invalidateQueries({ queryKey: ["editing", projectId] }), client.invalidateQueries({ queryKey: ["projects"] }), client.invalidateQueries({ queryKey: ["baselines", projectId] })]);
      editor.resumeAfterSave();
      setRefreshOpen(false); setSaveNotice(`Project refreshed (${countLabel(count, "change", "changes")}). Export a new file before you edit the file again. For manual edits here, choose another Change Set or create one with a reason.`);
    }} /> : null}
    {createProjectOpen && canCreateProject ? <CreateProjectDialog fromTemplate={createProjectOpen === "template"} onClose={() => setCreateProjectOpen(null)} onCreated={async id => {
      await projects.refetch({ throwOnError: true });
      const leavingAfterSave = editor.resumeAfterSave();
      const fromTemplate = createProjectOpen === "template";
      if (!leavingAfterSave) { setChosenProject(id); setEditMode(!fromTemplate); }
      setCreateProjectOpen(null); editor.end();
      if (fromTemplate) setSaveNotice("Project created from template.");
      else if (!leavingAfterSave) setPendingChooser(id);
    }} /> : null}
    {/* Tabs Scope · Estimates · Baselines · Plan · Progress · Calculators · Staffing (every project, D-209 / ADR-110) · History (#792, #760; D-137 / ADR-075 §2; previously Daily View, Calculation Review, Baselines & Delta). */}
    <nav className="primary-nav" aria-label="Workspace views" data-region="tabs" onFocusCapture={event => {
      if (event.currentTarget.scrollWidth > event.currentTarget.clientWidth && event.target instanceof HTMLButtonElement && event.target.matches(":focus-visible")) {
        event.target.scrollIntoView({ block: "nearest", inline: "center" });
      }
    }}><button aria-pressed={activeView.mode === "daily"} onClick={() => updateView(view => ({ ...view, mode: "daily" }))}>Scope</button>
      <button aria-pressed={activeView.mode === "review"} disabled={!projectId} onClick={() => updateView(view => ({ ...view, mode: "review" }))}>Estimates</button>
      <button aria-pressed={activeView.mode === "baselines"} disabled={!projectId} onClick={() => guardDeparture(() => { editor.end(); setSaveNotice(null); updateView(view => ({ ...view, mode: "baselines" })); })}>Baselines</button>
      <button aria-pressed={activeView.mode === "plan"} disabled={!projectId} onClick={() => guardDeparture(() => { editor.end(); setSaveNotice(null); updateView(view => ({ ...view, mode: "plan" })); })}>Plan</button>
      <button aria-pressed={activeView.mode === "progress"} disabled={!projectId} onClick={() => guardDeparture(() => { editor.end(); setSaveNotice(null); updateView(view => ({ ...view, mode: "progress" })); })}>Progress</button>
      <button aria-pressed={activeView.mode === "calculators"} disabled={!projectId} onClick={() => guardDeparture(() => { editor.end(); setSaveNotice(null); updateView(view => ({ ...view, mode: "calculators" })); })}>Calculators</button>
      <button aria-pressed={activeView.mode === "staffing"} disabled={!projectId} onClick={() => guardDeparture(() => { editor.end(); setSaveNotice(null); updateView(view => ({ ...view, mode: "staffing" })); })}>Staffing</button>
      <button aria-pressed={activeView.mode === "history"} disabled={!projectId} onClick={() => guardDeparture(() => { editor.end(); setSaveNotice(null); updateView(view => ({ ...view, mode: "history" })); })}>History</button></nav>
    {/* The details pane spans from below the tabs to the status bar, beside the message stack and content (ADR-075 §2). */}
    <div className="workspace-body" ref={attachBody}><div className="workspace-column">
    <MessageStack pinnedTarget={setPinnedTarget} errorTarget={setErrorsTarget} viewTarget={setMessagesTarget}
      lead={editMode && browserActor ? <div className="editing-bar" role="group" aria-label="Edit mode" data-testid="editing-bar">
        <Pencil size={16} aria-hidden="true" /><span className="editing-bar__actor">Editing as <strong>{browserActor.displayName}</strong></span>
        <div className="editing-bar__change-set" ref={setChangeSetTarget} />
      </div> : null}>
      {/* Errors first: a new error is never hidden behind an info bar in the compact message row (R1 follow-up c). */}
      {editingFailed ? <MessageBar tone="error" role="alert" actions={<MessageAction disabled={editing.isFetching} onClick={() => void editing.refetch()}>Retry editing</MessageAction>}>{editing.error?.message}</MessageBar> : null}
      {visibility.error ? <MessageBar tone="error" role="alert" onDismiss={visibility.dismissError}>{visibility.error}</MessageBar> : null}
      <MessageBar live shown={restartVisible} tone="warning" className="database-restart-message" actions={restartVisible ? <MessageLink href="/diagnostics">Open diagnosis</MessageLink> : null} onDismiss={restartVisible ? () => dismiss(at!) : undefined}>{restartVisible ? <>The database restarted at <time dateTime={at!} title={utcTime(at!)}>{localTime(at!, "card")}</time>.</> : null}</MessageBar>
      <MessageBar live shown={!!shareNotice} tone="info" onDismiss={() => setShareNotice(null)}>{shareNotice}</MessageBar>
      {viewer ? <MessageBar tone="info">Viewer access is read-only.</MessageBar> : null}
      {editPaused ? <MessageBar tone="info">Editing is paused on this read-only tab. Switch back to Scope or Estimates to keep editing.</MessageBar> : null}
      <MessageBar live shown={editingStale} tone={editingRefreshing ? "info" : "warning"} className="editing-freshness-message"
        actions={editingRefreshing ? null : <MessageAction onClick={() => void client.invalidateQueries({ queryKey: ["editing", projectId] })}>Retry</MessageAction>}>
        {!editingStale ? null : editingRefreshing ? "Refreshing editing data…" : "Editing data is out of date after a recent save. Choose Retry before you edit again."}</MessageBar>
      <MessageBar live shown={!!saveNotice} tone="info" success tour="save-notice" onDismiss={() => setSaveNotice(null)}>{saveNotice}</MessageBar>
    </MessageStack>
    <ShellSlotProvider slots={shellSlots}><main className="workspace">
      {/* Inside main so the confirmation's footer is not a page contentinfo landmark (E-4). */}
      {visibility.dialog}
      {editingUsed && projectId && !projectMissing && !viewer ? <EditingWorkbench key={`editing:${projectId}`} projectId={projectId} active={editMode} query={editing} editorsReady={editorsReady} selectedId={activeView.selectedId} session={sessionKind === "calculator" || copySession || templateSettingSession ? null : editor.session} activeSessionId={editor.activeSessionId} onTarget={editItem} onEnd={endEditing}
        onPaneHosted={setPaneEditor} onSaved={savedEdit} /> : null}
      {editor.session?.target.kind === "calculator" ? <EditorSessionScope><ConfiguredCalculatorEditor key={editor.session.id} target={editor.session.target}
        registerReload={reload => { calculatorReload.current = reload; }} onClose={() => { editor.end(); }}
        onSaved={record => { updateView(view => ({ ...view, calculatorVersionId: record.id })); void Promise.all([client.invalidateQueries({ queryKey: ["calculators"] }), client.invalidateQueries({ queryKey: ["editing"] })]); }} /></EditorSessionScope> : null}
      {templateSettingSession && selectedProject ? <EditorSessionScope><ProjectTemplateDialog key={templateSettingSession.id} project={selectedProject}
        onClose={() => { endEditing(templateSettingSession.id, "cancel"); }}
        onSaved={(id, isTemplate) => {
          void Promise.all([client.invalidateQueries({ queryKey: ["projects"] }), client.invalidateQueries({ queryKey: ["scope", id] }),
            client.invalidateQueries({ queryKey: ["editing", id] }), client.invalidateQueries({ queryKey: ["template-library"] })]);
          editor.resumeAfterSave(templateSettingSession.id);
          if (endEditing(templateSettingSession.id, "cancel")) setSaveNotice(isTemplate ? "Project marked as a template." : "Project removed from templates.");
        }} /></EditorSessionScope> : null}
      {copySession ? <EditorSessionScope><CopyProjectDialog key={copySession.id} source={copySession.target.kind === "copy" ? copySession.target : undefined}
        destinations={copyTargets} canInsert={copySession.target.kind === "copy" || editMode || copyFromViewer} registerReload={registerCopyReload}
        onClose={() => { endEditing(copySession.id, "cancel"); }}
        onCopied={(copy, name, code) => {
          setSavedSequences(current => ({ ...current, [copy.projectId]: Math.max(current[copy.projectId] ?? 0, copy.committedSequence) }));
          void Promise.all([
            client.invalidateQueries({ queryKey: ["scope", copy.projectId] }),
            client.invalidateQueries({ queryKey: ["editing", copy.projectId] }),
            client.invalidateQueries({ queryKey: ["plan", copy.projectId] }),
            client.invalidateQueries({ queryKey: ["baselines", copy.projectId] }),
            client.invalidateQueries({ queryKey: ["projects"] }),
          ]);
          editor.resumeAfterSave(copySession.id);
          if (endEditing(copySession.id, "cancel")) setSaveNotice(`Copied ${countLabel(copy.itemCount, "item", "items")} to ${code === name ? name : `${code} · ${name}`}.`);
        }} /></EditorSessionScope> : null}
      {!databaseConfigured ? <StatePanel headingLevel={1} title="Database configuration required" message="Connect the local PostgreSQL database to browse projects." />
        : projects.isError ? <div role="alert"><StatePanel headingLevel={1} title="Projects could not be loaded" message={projects.error.message} retry={() => void projects.refetch()} /></div>
        : projects.isPending ? <div role="status"><StatePanel headingLevel={1} title="Loading projects…" message="Loading your project list." /></div>
        : projectMissing ? <StatePanel headingLevel={1} title="Project was not found" message="Select a project from the project list." />
        : !projectId ? <StatePanel headingLevel={1} title={projects.data?.length ? "All projects are hidden" : entra ? "No projects are shared with you yet." : "No projects yet"}
          message={projects.data?.length ? "Open the project switcher, turn on Show hidden projects and select a project to open it." : entra ? "Ask a project Owner to share one with you, or create a project." : "Create a project to start building your scope and project choices."}
          action={<div className="editing-actions"><button type="button" className="tool-button primary-action" onClick={openCreateProject}>Create project</button><button type="button" className="tool-button" onClick={openImportProject}>Import project</button></div>} />
        : activeView.mode === "baselines" ? <BaselinesScreen key={`baselines:${projectId}`} projectId={projectId} canCreate={!viewer} editing={editingActive} archived={selectedProject?.status === "ARCHIVED"} onPaneActivity={setBaselineActivity} />
        : activeView.mode === "plan" ? <PlanScreen key={`plan:${projectId}`} projectId={projectId} onSetPhaseDates={canStartEditing ? opener => startEditing({ kind: "phases" }, opener) : undefined} />
        : activeView.mode === "progress" ? <ProgressScreen key={`progress:${projectId}`} projectId={projectId} baselineId={activeView.progressBaselineId ?? null}
          onBaseline={progressBaselineId => updateView(view => ({ ...view, progressBaselineId }))}
          onOpenBaselines={() => guardDeparture(() => { editor.end(); setSaveNotice(null); updateView(view => ({ ...view, mode: "baselines" })); })}
          onImportHours={canStartEditing ? opener => startEditing({ kind: "jira-logged-effort" }, opener) : undefined}
          onCloseWeek={canStartEditing ? opener => startEditing({ kind: "close-week" }, opener) : undefined}
          onCloseWeekAgain={canCloseWeekAgain ? opener => startEditing({ kind: "close-week" }, opener, "progress") : undefined}
          canEdit={canStartEditing} onOpenItem={openItemInScope} />
        : activeView.mode === "calculators" ? <CalculatorsScreen key={`calculators:${projectId}`} projectId={projectId} editing={editMode && !!browserActor} onAuthor={target => { if (editMode && browserActor) editor.begin(target); }} selectedId={activeView.calculatorVersionId ?? null} onSelect={id => updateView(view => ({ ...view, calculatorVersionId: id }))} />
        : activeView.mode === "staffing" ? <StaffingScreen key={`staffing:${projectId}`} projectId={projectId}
          sequence={workspace.data ? Math.max(workspace.data.sequence, savedSequences[projectId] ?? 0) : undefined}
          measure={activeView.staffingMeasure ?? "hours"} selection={activeView.staffingSelection ?? emptyStaffingSelection}
          onMeasure={staffingMeasure => updateView(view => ({ ...view, staffingMeasure }))}
          onSelect={staffingSelection => updateView(view => ({ ...view, staffingSelection }))} />
        : activeView.mode === "history" ? <ProjectHistoryScreen key={`history:${projectId}`} projectId={projectId}
          filters={activeView.historyFilters ?? emptyHistoryFilters} onFilters={historyFilters => updateView(view => ({ ...view, historyFilters }))}
          onOpenItem={itemId => openItemInScope(itemId, "History")} />
        : workspace.isPending ? <div role="status"><StatePanel headingLevel={1} title="Loading project scope…" message="Loading saved project scope." /></div>
        : workspace.isError ? <div role="alert"><StatePanel headingLevel={1} title="Scope could not be loaded" message={workspace.error.message} retry={() => void workspace.refetch()} /></div>
        : <LoadedWorkspace key={`workspace:${projectId}`} workspace={workspace.data} view={activeView} updateView={updateView} onOpen={openItem}
          refreshing={workspace.isFetching} refresh={() => editor.guard(() => { void Promise.all([workspace.refetch(), projects.refetch(), client.invalidateQueries({ queryKey: ["editing", projectId] })]); })}
          restoreScroll={restoreScroll} saveScroll={saveScroll} paneRequest={paneRequest?.projectId === projectId ? paneRequest : null} onPaneRequestConsumed={consumePaneRequest} retireFocus={retireFocus?.projectId === projectId ? retireFocus : null} onRetireFocusConsumed={consumeRetireFocus} savedSequence={savedSequences[projectId] ?? 0} editMode={editMode} editorsReady={editorsReady} editingError={editing.isError} onEdit={editItem}
          copyFromViewer={copyFromViewer} onStartEditing={canStartEditing ? startEditing : undefined} paneEditor={paneEditor !== null} onTabChange={recordPaneTab} onNewProject={openCreateProject} onImportProject={openImportProject} />}
    </main></ShellSlotProvider>
    </div><div className="details-pane-host" ref={attachHost} /></div>
    <StatusBar databaseRestart={at} viewTarget={setStatusTarget} hidden={!!selectedProject?.hidden} archived={selectedProject?.status === "ARCHIVED"}
      mode={editPaused ? "Editing paused" : editingActive ? "Editing" : "Viewing"}
      snapshot={projectId && !readOnlyView && !baselineView && workspace.data ? { sequence: workspace.data.sequence, refreshing: workspace.isFetching } : null} />
    <EditorGuardDialog />
  </div></DetailsPaneProvider></EditorSessionProvider></ShortcutsProvider>;
}
