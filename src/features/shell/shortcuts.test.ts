import { describe, expect, it } from "vitest";
import { findShortcut, isTextEntry, shortcutHints, shortcuts, shouldIgnore, type ShortcutAvailability, type ShortcutContext, type ShortcutEvent } from "./shortcuts";
import { modeToggleName } from "./app-bar";
const event: ShortcutEvent = { key: "m", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, defaultPrevented: false, isComposing: false, keyCode: 77, repeat: false };
const ready: ShortcutAvailability = { modeEnabled: true, editing: true, editorsReady: true, projectActive: true, selection: "WORK_PACKAGE", hasAddParent: true, hasRootGroup: true };
const available = (id: string, context: ShortcutAvailability) => shortcuts.find(shortcut => shortcut.id === id)!.available(context);
describe("global shortcut registry", () => {
  it.each([["?", false, "help"], ["?", true, "help"], ["m", false, "mode"], ["M", false, "mode"], ["g", false, "group"], ["G", false, "group"], ["g", true, "root-group"], ["G", true, "root-group"], ["w", false, "work-package"], ["w", true, "root-work-package"], ["e", false, "estimate"], ["i", false, "item"]] as const)("looks up event.key %s with Shift=%s", (key, shiftKey, id) => {
    expect(findShortcut({ key, shiftKey })?.id).toBe(id);
  });
  it("uses Shift rather than Caps Lock and leaves unassigned keys alone", () => {
    expect(findShortcut({ key: "M", shiftKey: true })).toBeUndefined();
    expect(findShortcut({ key: "r", shiftKey: false })).toBeUndefined();
  });
  it.each(["defaultPrevented", "isComposing", "repeat", "ctrlKey", "altKey", "metaKey"] as const)("ignores %s", flag => {
    expect(shouldIgnore({ ...event, [flag]: true }, { enabled: true })).toBe(true);
  });
  it("ignores legacy IME, AltGr, and the off switch", () => {
    expect(shouldIgnore({ ...event, keyCode: 229 }, { enabled: true })).toBe(true);
    expect(shouldIgnore({ ...event, ctrlKey: true, altKey: true }, { enabled: true })).toBe(true);
    expect(shouldIgnore(event, { enabled: false })).toBe(true);
  });
  it.each(["text", "hidden"])("ignores %s input", type => {
    expect(shouldIgnore(event, { enabled: true, entryScopes: [{ tag: "input", type }] })).toBe(true);
  });
  it.each(["button", "checkbox", "radio", "range", "color", "file", "submit", "reset", "image"])("allows %s input", type => {
    expect(isTextEntry({ tag: "input", type })).toBe(false);
  });
  it.each([{ tag: "input" }, { tag: "textarea" }, { tag: "select" }, { tag: "span", contentEditable: true }, ...["textbox", "combobox", "searchbox", "spinbutton"].map(role => ({ tag: "div", role }))])("ignores text entry %j", scope => {
    expect(shouldIgnore(event, { enabled: true, entryScopes: [scope] })).toBe(true);
  });
  it.each(["modalOpen", "menuOpen", "filterOpen", "projectSwitcherOpen", "fieldHelpOpen", "tourOpen", "editorOpen", "projectDialogOpen", "nameDialogOpen"] as const)("ignores %s", (flag: keyof ShortcutContext) => {
    expect(shouldIgnore(event, { enabled: true, [flag]: true })).toBe(true);
  });
  it("allows a plain event outside all blocked scopes", () => expect(shouldIgnore(event, { enabled: true })).toBe(false));
  it("mirrors disabled controls for viewing, freshness, archived projects and selection", () => {
    for (const shortcut of shortcuts) expect(shortcut.available(ready), shortcut.id).toBe(true);
    for (const state of [{ editing: false }, { editorsReady: false }, { projectActive: false }]) {
      for (const shortcut of shortcuts.filter(shortcut => shortcut.group === "In Editing")) expect(shortcut.available({ ...ready, ...state }), shortcut.id).toBe(false);
    }
    expect(available("mode", { ...ready, modeEnabled: false })).toBe(false);
    expect(available("estimate", { ...ready, selection: "GROUP" })).toBe(false);
    expect(available("estimate", { ...ready, selection: null })).toBe(false);
    expect(available("item", { ...ready, selection: null })).toBe(false);
    expect(available("item", { ...ready, selection: "GROUP" })).toBe(true);
    expect(available("root-work-package", { ...ready, hasRootGroup: false })).toBe(false);
    expect(available("work-package", { ...ready, hasRootGroup: false })).toBe(true);
    expect(available("work-package", { ...ready, hasRootGroup: false, hasAddParent: false })).toBe(false);
    expect(available("group", { ...ready, selection: null, hasRootGroup: false, hasAddParent: false })).toBe(true);
  });
  it("omits hints when off and keeps split-toggle labels in their accessible names", () => {
    expect(shortcutHints("group", false)).toEqual({});
    expect(shortcutHints("root-group", true, "Group at top level")).toEqual({ "aria-keyshortcuts": "Shift+G", title: "Group at top level (Shift+G)" });
    expect(modeToggleName("viewing")).toBe("Viewing: switch to Editing");
    expect(modeToggleName("editing")).toBe("Editing: switch to Viewing");
    expect(modeToggleName("paused")).toBe("Editing paused: switch to Editing");
  });
});
