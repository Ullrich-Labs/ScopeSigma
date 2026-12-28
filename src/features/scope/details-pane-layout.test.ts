import { describe, expect, it } from "vitest";
import {
  clampPaneWidth, defaultPaneLayout, dragWidth, GRID_MIN_WIDTH, paneActivities, paneBounds, parsePaneLayout, preferredWidth,
  serializePaneLayout, splitterKeyWidth, withSavedWidth,
} from "./details-pane-layout";

describe("details pane layout record", () => {
  it.each([null, "broken", "null", "[]", "42"])("falls back to the defaults for unusable storage: %s", raw => {
    expect(parsePaneLayout(raw)).toEqual(defaultPaneLayout);
  });
  it("is open by default on first use", () => {
    expect(defaultPaneLayout.open).toBe(true);
    expect(parsePaneLayout("{}")).toEqual(defaultPaneLayout);
  });
  it("keeps valid widths and the open flag, dropping corrupt or below-minimum values", () => {
    expect(parsePaneLayout('{"viewWidth":612.4,"estimateWidth":500,"wideWidth":"900","open":false,"draft":"x"}'))
      .toEqual({ viewWidth: 612, estimateWidth: null, wideWidth: null, open: false });
    expect(parsePaneLayout('{"viewWidth":1e999,"open":"no"}')).toEqual(defaultPaneLayout);
    expect(parsePaneLayout('{"viewWidth":399}').viewWidth).toBeNull();
    expect(parsePaneLayout('{"viewWidth":4001}').viewWidth).toBeNull();
  });
  it("serializes only presentation preferences and omits absent widths", () => {
    const layout = withSavedWidth({ ...defaultPaneLayout, open: false }, "view", 640.6);
    expect(JSON.parse(serializePaneLayout(layout))).toEqual({ open: false, viewWidth: 641 });
    expect(parsePaneLayout(serializePaneLayout(layout))).toEqual(layout);
  });
  it("prefers the saved width of the activity, otherwise its default", () => {
    expect(preferredWidth(defaultPaneLayout, "view")).toBe(560);
    expect(preferredWidth(withSavedWidth(defaultPaneLayout, "view", 700), "view")).toBe(700);
    expect(preferredWidth(withSavedWidth(defaultPaneLayout, "view", 700), "wide")).toBe(paneActivities.wide.defaultWidth);
    expect(paneActivities.estimate.minWidth).toBe(760);
  });
});

describe("details pane bounds", () => {
  it("leaves the grid minimum beside the pane at the two reference widths", () => {
    // 1440×900 and 1280×720 windows: the workspace body spans the window width.
    expect(paneBounds("view", 1440)).toEqual({ min: 400, max: 1440 - 8 - GRID_MIN_WIDTH - 40, fits: true });
    expect(paneBounds("view", 1280)).toEqual({ min: 400, max: 712, fits: true });
    // D1: the 720 px estimate content plus padding does not fit beside the grid at 1280.
    expect(paneBounds("estimate", 1280).fits).toBe(false);
    expect(paneBounds("estimate", 1440).fits).toBe(true);
  });
  it("turns into the full-width view when even the minimum does not fit", () => {
    expect(paneBounds("view", 968).fits).toBe(true);
    expect(paneBounds("view", 967)).toEqual({ min: 400, max: 400, fits: false });
  });
  it("clamps on apply without changing the stored preference", () => {
    const layout = withSavedWidth(defaultPaneLayout, "view", 900);
    expect(clampPaneWidth(preferredWidth(layout, "view"), paneBounds("view", 1280))).toBe(712);
    expect(layout.viewWidth).toBe(900);
    expect(clampPaneWidth(10, paneBounds("view", 1280))).toBe(400);
  });
});

describe("details pane splitter", () => {
  const bounds = paneBounds("view", 1440);
  it("moves 16 px, 64 px with Shift, and jumps to the bounds", () => {
    expect(splitterKeyWidth("ArrowLeft", false, 560, bounds)).toBe(576);
    expect(splitterKeyWidth("ArrowRight", false, 560, bounds)).toBe(544);
    expect(splitterKeyWidth("ArrowLeft", true, 560, bounds)).toBe(624);
    expect(splitterKeyWidth("ArrowRight", true, 560, bounds)).toBe(496);
    expect(splitterKeyWidth("Home", false, 560, bounds)).toBe(400);
    expect(splitterKeyWidth("End", false, 560, bounds)).toBe(bounds.max);
    expect(splitterKeyWidth("ArrowRight", true, 420, bounds)).toBe(400);
    expect(splitterKeyWidth("Enter", false, 560, bounds)).toBeNull();
    expect(splitterKeyWidth("ArrowUp", false, 560, bounds)).toBeNull();
  });
  it("widens the pane as the pointer moves left", () => {
    expect(dragWidth(560, 800, 700, bounds)).toBe(660);
    expect(dragWidth(560, 800, 900, bounds)).toBe(460);
    expect(dragWidth(560, 800, -2000, bounds)).toBe(bounds.max);
  });
});
