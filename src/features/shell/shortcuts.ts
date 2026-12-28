import type { ScopeNodeType } from "@/shared/enumerations";

/** Global character shortcuts. Pure definitions/scoping; the hook supplies browser observations. */
export interface ShortcutAvailability {
  modeEnabled?: boolean;
  editing?: boolean;
  editorsReady?: boolean;
  projectActive?: boolean;
  selection?: ScopeNodeType | null;
  hasAddParent?: boolean;
  hasRootGroup?: boolean;
}
const editingAvailable = (context: ShortcutAvailability) => !!(context.editing && context.editorsReady && context.projectActive);
export const shortcuts = [
  { id: "help", key: "?", shift: false, hint: "?", group: "Anywhere", action: "Keyboard shortcuts", available: () => true },
  { id: "mode", key: "m", shift: false, hint: "M", group: "Anywhere", action: "Switch between Viewing and Editing", available: (context: ShortcutAvailability) => !!context.modeEnabled },
  { id: "group", key: "g", shift: false, hint: "G", group: "In Editing", action: "Add group under the selection, or at top level", available: editingAvailable },
  { id: "root-group", key: "g", shift: true, hint: "Shift+G", group: "In Editing", action: "Add group at top level", available: editingAvailable },
  { id: "work-package", key: "w", shift: false, hint: "W", group: "In Editing", action: "Add work package under the selection, or at top level", available: (context: ShortcutAvailability) => editingAvailable(context) && !!(context.hasAddParent || context.hasRootGroup) },
  { id: "root-work-package", key: "w", shift: true, hint: "Shift+W", group: "In Editing", action: "Add work package at top level", available: (context: ShortcutAvailability) => editingAvailable(context) && !!context.hasRootGroup },
  { id: "estimate", key: "e", shift: false, hint: "E", group: "In Editing", action: "Create or edit estimate for the selected work package", available: (context: ShortcutAvailability) => editingAvailable(context) && context.selection === "WORK_PACKAGE" },
  { id: "item", key: "i", shift: false, hint: "I", group: "In Editing", action: "Edit the selected item", available: (context: ShortcutAvailability) => editingAvailable(context) && !!context.selection },
] as const;
export type ShortcutId = typeof shortcuts[number]["id"];
export interface ShortcutEvent {
  key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean;
  defaultPrevented: boolean; isComposing: boolean; keyCode: number; repeat: boolean;
}
export interface EntryScope { tag: string; type?: string; contentEditable?: boolean; role?: string | null }
export interface ShortcutContext {
  enabled: boolean;
  /** Target and active element ancestry, observed by the browser adapter. */
  entryScopes?: readonly EntryScope[];
  modalOpen?: boolean; menuOpen?: boolean; filterOpen?: boolean; projectSwitcherOpen?: boolean;
  fieldHelpOpen?: boolean; tourOpen?: boolean; editorOpen?: boolean; projectDialogOpen?: boolean; nameDialogOpen?: boolean;
}
const nonTextInputs = new Set(["button", "checkbox", "radio", "range", "color", "file", "submit", "reset", "image"]);
export function isTextEntry(scope: EntryScope): boolean {
  return (scope.tag === "input" && !nonTextInputs.has(scope.type ?? "text")) || scope.tag === "textarea" || scope.tag === "select"
    || !!scope.contentEditable || ["textbox", "combobox", "searchbox", "spinbutton"].includes(scope.role ?? "");
}
export function shouldIgnore(event: ShortcutEvent, context: ShortcutContext): boolean {
  if (!context.enabled || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return true;
  if (context.entryScopes?.some(isTextEntry)) return true;
  if (context.modalOpen || context.menuOpen || context.filterOpen || context.projectSwitcherOpen || context.fieldHelpOpen || context.tourOpen) return true;
  return !!(context.editorOpen || context.projectDialogOpen || context.nameDialogOpen);
}
export function findShortcut(event: Pick<ShortcutEvent, "key" | "shiftKey">) {
  return shortcuts.find(shortcut => shortcut.key === "?" ? event.key === "?" : shortcut.key === event.key.toLowerCase() && shortcut.shift === event.shiftKey);
}
export function shortcutHints(id: ShortcutId, enabled: boolean, action?: string) {
  const shortcut = shortcuts.find(shortcut => shortcut.id === id)!;
  return enabled ? { "aria-keyshortcuts": shortcut.hint, title: `${action ?? shortcut.action} (${shortcut.hint})` } : {};
}
