"use client";

import type { EditingTarget } from "@/features/editing/editing-workbench";
import { useShortcuts } from "@/features/help/shortcuts-preference";
import { shortcutHints } from "@/features/shell/shortcuts";
import { StatePanel } from "@/features/scope/state-panel";
import { FileUp, FolderPlus, Plus } from "lucide-react";

const title = "This project has no scope yet.";
const firstGroup: EditingTarget = { kind: "create-scope", nodeType: "GROUP" };

/**
 * An empty project's state (#767; ADR-075 §2, §4.3). Viewing offers Add first group, which switches to Editing (asking
 * for the name when needed) and then opens Add group; people who cannot edit (Viewers, archived projects) see the text
 * only. Editing offers Add first group, Add work package (which needs a root group first, ROOT_NOT_GROUP), New project
 * and Import project. Each is a guarded transition; without a chosen Change Set, Add opens the Change Set chooser first.
 */
export function EmptyProject({ editMode, editorsReady, active, onEdit, onStartEditing, onNewProject, onImportProject }: {
  editMode: boolean; editorsReady: boolean; active: boolean; onEdit: (target: EditingTarget) => void;
  /** Switches to Editing and opens the target; absent when this person cannot edit the project. */
  onStartEditing?: (target: EditingTarget, opener: HTMLButtonElement) => void; onNewProject: () => void; onImportProject: () => void;
}) {
  const shortcutsOn = useShortcuts();
  const message = "Start with a group: it becomes the project root, and work packages go inside it.";
  if (!editMode) return <StatePanel title={title} message={onStartEditing && active ? message : "This project has no active scope items yet."}
    action={onStartEditing && active ? <div className="editing-actions" role="group" aria-label="Add scope">
      <button type="button" className="tool-button primary-action" data-launcher="empty-add-group" onClick={event => onStartEditing(firstGroup, event.currentTarget)}><Plus size={14} aria-hidden="true" />Add first group</button>
    </div> : undefined} />;
  const disabled = !editorsReady || !active;
  return <StatePanel title={title} message={`${message} Each save is recorded in the chosen Change Set.`}
    action={<div className="empty-project-actions">
      <div className="editing-actions" role="group" aria-label="Add scope">
        <button type="button" className="tool-button primary-action" disabled={disabled} {...shortcutHints("group", shortcutsOn, "Add first group")} data-launcher="empty-add-group" onClick={() => onEdit(firstGroup)}><Plus size={14} aria-hidden="true" />Add first group</button>
        <button type="button" className="tool-button" disabled aria-describedby="empty-add-work-package-reason"><Plus size={14} aria-hidden="true" />Add work package</button>
        <span id="empty-add-work-package-reason" className="empty-project-reason">Create a root group first</span>
      </div>
      <div className="editing-actions" role="group" aria-label="Project actions">
        <button type="button" className="tool-button" disabled={!editorsReady} onClick={onNewProject}><FolderPlus size={14} aria-hidden="true" />New project…</button>
        <button type="button" className="tool-button" disabled={!editorsReady} onClick={onImportProject}><FileUp size={14} aria-hidden="true" />Import project…</button>
      </div>
    </div>} />;
}
