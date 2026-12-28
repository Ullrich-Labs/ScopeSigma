import { describe, expect, it } from "vitest";
import { placeMenuPopup } from "./app-menu";

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
const viewport = { width: 1280, height: 720 };

describe("placeMenuPopup (slice 13a review A1)", () => {
  it("aligns right edges below the trigger like the former right:0", () => {
    expect(placeMenuPopup(rect(1000, 100, 90, 32), { width: 220, height: 200 }, viewport)).toEqual({ left: 870, top: 138, maxHeight: 574 });
  });
  it("shifts a popup that would pass the left edge back inside (trigger at the start of a wrapped row)", () => {
    expect(placeMenuPopup(rect(31, 272, 94, 32), { width: 220, height: 280 }, viewport).left).toBe(8);
  });
  it("never passes the right edge", () => {
    expect(placeMenuPopup(rect(1250, 10, 40, 32), { width: 320, height: 100 }, viewport).left).toBe(1280 - 320 - 8);
  });
  it("opens above when it does not fit below and more room is above", () => {
    expect(placeMenuPopup(rect(100, 300, 90, 32), { width: 220, height: 280 }, { width: 640, height: 360 })).toEqual({ left: 8, top: 14, maxHeight: 286 });
  });
  it("stays below with a scrolling height when below is the larger side", () => {
    expect(placeMenuPopup(rect(100, 100, 90, 32), { width: 220, height: 400 }, { width: 640, height: 360 })).toEqual({ left: 8, top: 138, maxHeight: 214 });
  });
  it("keeps the menu inside the viewport when its trigger scrolled above the viewport (R3 release review)", () => {
    const box = placeMenuPopup(rect(100, -100, 90, 32), { width: 220, height: 200 }, { width: 640, height: 360 });
    expect(box.top).toBeGreaterThanOrEqual(8);
    expect(box.top + Math.min(200, box.maxHeight)).toBeLessThanOrEqual(352);
  });
  it("keeps the menu inside the viewport when its trigger is below the viewport", () => {
    const box = placeMenuPopup(rect(100, 500, 90, 32), { width: 220, height: 200 }, { width: 640, height: 360 });
    expect(box.top).toBeGreaterThanOrEqual(8);
    expect(box.top + Math.min(200, box.maxHeight)).toBeLessThanOrEqual(352);
  });
  it("fits a tall menu into a shrunken window by scrolling inside it", () => {
    const box = placeMenuPopup(rect(100, 40, 90, 32), { width: 220, height: 400 }, { width: 640, height: 200 });
    expect(box.top).toBe(78);
    expect(box.maxHeight).toBe(114);
    expect(box.top + Math.min(400, box.maxHeight)).toBeLessThanOrEqual(192);
  });
});
