import { describe, expect, it } from "vitest";
import { isShellRegion, nextRegion, regionOrder } from "./region-cycle";

describe("F6 region cycle", () => {
  it("follows the ADR-075 order and wraps", () => {
    expect(regionOrder).toEqual(["app-bar", "tabs", "messages", "toolbar", "grid", "pane", "status"]);
    const all = [...regionOrder];
    expect(nextRegion(all, "app-bar")).toBe("tabs");
    expect(nextRegion(all, "grid")).toBe("pane");
    expect(nextRegion(all, "pane")).toBe("status");
    expect(nextRegion(all, "status")).toBe("app-bar");
  });
  it("cycles backwards with Shift", () => {
    const all = [...regionOrder];
    expect(nextRegion(all, "app-bar", true)).toBe("status");
    expect(nextRegion(all, "pane", true)).toBe("grid");
  });
  it("skips regions that cannot take focus, including the current one when it disappeared", () => {
    expect(nextRegion(["app-bar", "tabs", "toolbar", "grid", "status"], "tabs")).toBe("toolbar");
    expect(nextRegion(["app-bar", "tabs", "toolbar", "grid", "status"], "grid")).toBe("status");
    expect(nextRegion(["app-bar", "grid"], "pane")).toBe("app-bar");
    expect(nextRegion(["app-bar", "grid"], "pane", true)).toBe("grid");
  });
  it("starts at the first or last region from outside every region", () => {
    expect(nextRegion(["tabs", "grid"], null)).toBe("tabs");
    expect(nextRegion(["tabs", "grid"], null, true)).toBe("grid");
    expect(nextRegion([], null)).toBeNull();
  });
  it("recognizes region names", () => {
    expect(isShellRegion("pane")).toBe(true);
    expect(isShellRegion("dialog")).toBe(false);
    expect(isShellRegion(undefined)).toBe(false);
  });
});
