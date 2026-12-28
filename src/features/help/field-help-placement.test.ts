import { describe, expect, it } from "vitest";
import { placeFieldHelp, type HelpRect } from "./field-help-placement";

const viewport = { width: 1280, height: 720 };
const box = { width: 300, height: 200 };
const trigger = (top: number, left: number): HelpRect => ({ top, bottom: top + 22, left, right: left + 22 });
const overlaps = (anchor: HelpRect, place: { top: number; left: number; maxHeight: number | null }) => {
  const height = place.maxHeight ?? box.height;
  return place.left < anchor.right && place.left + box.width > anchor.left && place.top < anchor.bottom && place.top + height > anchor.top;
};

describe("field-help placement (a11y audit F-12)", () => {
  it("goes below the trigger when the bubble fits there", () => {
    expect(placeFieldHelp(trigger(100, 40), box, viewport)).toEqual({ top: 128, left: 40, maxHeight: null });
  });
  it("goes above when only the space above fits", () => {
    expect(placeFieldHelp(trigger(600, 40), box, viewport)).toEqual({ top: 394, left: 40, maxHeight: null });
  });
  it("goes beside the trigger when neither vertical side fits", () => {
    const anchor = trigger(150, 40), place = placeFieldHelp(anchor, box, { width: 1280, height: 320 });
    expect(place).toEqual({ top: 112, left: 68, maxHeight: null });
    expect(overlaps(anchor, place)).toBe(false);
  });
  it("uses the left side when the right side is too narrow", () => {
    const anchor = trigger(150, 900), place = placeFieldHelp(anchor, box, { width: 960, height: 320 });
    expect(place.left).toBe(594);
    expect(overlaps(anchor, place)).toBe(false);
  });
  it("caps the height on the larger vertical side when nothing fits, without covering the trigger", () => {
    const small = { width: 320, height: 256 };
    for (const top of [30, 60, 117, 180, 210]) {
      const anchor = trigger(top, 150), place = placeFieldHelp(anchor, box, small);
      expect(place.maxHeight).not.toBeNull();
      expect(overlaps(anchor, place)).toBe(false);
      expect(place.top).toBeGreaterThanOrEqual(0);
      expect(place.top + place.maxHeight!).toBeLessThanOrEqual(small.height);
    }
  });
  it("keeps the bubble inside the viewport horizontally", () => {
    expect(placeFieldHelp(trigger(100, 1250), box, viewport).left).toBe(972);
  });
});
