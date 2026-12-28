import { describe, expect, it } from "vitest";
import { isTypeAheadKey, moveIndex, typeAheadIndex, wrapIndex } from "./project-switcher-keys";

describe("project switcher keys", () => {
  it("moves with arrows without wrapping and jumps with Home/End", () => {
    expect(moveIndex("ArrowDown", 0, 3)).toBe(1);
    expect(moveIndex("ArrowDown", 2, 3)).toBe(2);
    expect(moveIndex("ArrowUp", 0, 3)).toBe(0);
    expect(moveIndex("ArrowUp", 2, 3)).toBe(1);
    expect(moveIndex("Home", 2, 3)).toBe(0);
    expect(moveIndex("End", 0, 3)).toBe(2);
    expect(moveIndex("ArrowDown", -1, 3)).toBe(0);
    expect(moveIndex("ArrowUp", -1, 3)).toBe(2);
    expect(moveIndex("ArrowDown", 0, 0)).toBeNull();
    expect(moveIndex("Enter", 0, 3)).toBeNull();
  });

  it("accepts printable characters without modifiers", () => {
    expect(isTypeAheadKey({ key: "a", ctrlKey: false, metaKey: false, altKey: false })).toBe(true);
    expect(isTypeAheadKey({ key: "a", ctrlKey: true, metaKey: false, altKey: false })).toBe(false);
    expect(isTypeAheadKey({ key: " ", ctrlKey: false, metaKey: false, altKey: false })).toBe(false);
    expect(isTypeAheadKey({ key: "ArrowDown", ctrlKey: false, metaKey: false, altKey: false })).toBe(false);
  });

  it("treats Space as a character only while a type-ahead is in progress", () => {
    const space = { key: " ", ctrlKey: false, metaKey: false, altKey: false };
    expect(isTypeAheadKey(space, false)).toBe(false);
    expect(isTypeAheadKey(space, true)).toBe(true);
    expect(typeAheadIndex([["Packaging line", "DEMO-LINE"], ["Packaging cell", "DEMO-CELL"]], 1, "packaging l")).toBe(0);
  });

  it("wraps ↑/↓ between the popup items like the app-bar menus", () => {
    expect(wrapIndex("ArrowDown", 2, 3)).toBe(0);
    expect(wrapIndex("ArrowUp", 0, 3)).toBe(2);
    expect(wrapIndex("ArrowDown", -1, 3)).toBe(0);
    expect(wrapIndex("ArrowUp", -1, 3)).toBe(2);
    expect(wrapIndex("Home", 2, 3)).toBe(0);
    expect(wrapIndex("End", 0, 3)).toBe(2);
    expect(wrapIndex("ArrowDown", 0, 0)).toBeNull();
    expect(wrapIndex("Tab", 0, 3)).toBeNull();
  });

  const labels = [["Alpha line", "AL-1"], ["Beta cell", "BC-2"], ["alpine", "AP-3"], ["Gamma", "VAL-4"]];

  it("cycles through options starting with a repeated character", () => {
    expect(typeAheadIndex(labels, 0, "a")).toBe(2);
    expect(typeAheadIndex(labels, 2, "aa")).toBe(0);
    expect(typeAheadIndex(labels, 1, "b")).toBe(1);
  });

  it("finds a longer prefix from the current option and matches codes", () => {
    expect(typeAheadIndex(labels, 0, "alp")).toBe(0);
    expect(typeAheadIndex(labels, 1, "alp")).toBe(2);
    expect(typeAheadIndex(labels, 0, "val")).toBe(3);
    expect(typeAheadIndex(labels, 0, "zz")).toBe(-1);
    expect(typeAheadIndex([], 0, "a")).toBe(-1);
  });
});
