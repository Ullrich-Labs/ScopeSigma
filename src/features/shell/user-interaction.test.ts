import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A deferred focus move (the saved item's details tab) is dropped once the user pressed a key or pointer after it
// was requested, or moved focus after session-end rescues settled (ADR-075 §5.3).
describe("user interaction stamps", () => {
  let now = 0;
  let target: EventTarget;
  let frames: Array<() => void>;
  const settle = () => { now += 16; frames.splice(0).forEach(frame => frame()); };
  const focus = (control = new EventTarget()) => { now += 1; const event = new Event("focusin"); Object.defineProperty(event, "target", { value: control }); target.dispatchEvent(event); };
  beforeEach(() => {
    vi.resetModules();
    now = 100;
    target = new EventTarget();
    frames = [];
    vi.stubGlobal("Element", EventTarget);
    vi.stubGlobal("document", { body: new EventTarget() });
    vi.stubGlobal("requestAnimationFrame", (frame: () => void) => { frames.push(frame); });
    vi.stubGlobal("window", target);
    vi.stubGlobal("performance", { now: () => now });
  });
  afterEach(() => vi.unstubAllGlobals());
  const press = (type: "keydown" | "pointerdown", at: number) => { now = at; target.dispatchEvent(new Event(type)); };

  it("yields to focus moved to a control without a key or pointer press", async () => {
    const { interactionStamp, interactedSince } = await import("./user-interaction");
    const stamp = interactionStamp();
    settle();
    focus();
    expect(interactedSince(stamp)).toBe(true);
  });

  it("ignores automatic focus rescues before the session end settles", async () => {
    const { interactionStamp, interactedSince } = await import("./user-interaction");
    const stamp = interactionStamp();
    focus();
    settle();
    expect(interactedSince(stamp)).toBe(false);
    focus();
    expect(interactedSince(stamp)).toBe(true);
  });

  it("ignores its own focus call after settling, but still yields to later focus", async () => {
    const { interactionStamp, interactedSince, focusWithoutInteraction } = await import("./user-interaction");
    const stamp = interactionStamp();
    settle();
    const control = Object.assign(new EventTarget(), { focus: () => focus(control) });
    focusWithoutInteraction(control);
    expect(interactedSince(stamp)).toBe(false);
    focus();
    expect(interactedSince(stamp)).toBe(true);
  });

  it("ignores a routine's own move only for that routine's stamp, never for others or for nested focus", async () => {
    const { interactionStamp, interactedSince, focusOwnMove } = await import("./user-interaction");
    const own = interactionStamp();
    const other = interactionStamp();
    settle();
    const control = Object.assign(new EventTarget(), { focus: () => focus(control) });
    focusOwnMove(own, control);
    expect(interactedSince(own)).toBe(false);
    expect(interactedSince(other)).toBe(true);
    const redirecting = Object.assign(new EventTarget(), { focus: () => { focus(redirecting); focus(); } });
    focusOwnMove(own, redirecting);
    expect(interactedSince(own)).toBe(true);
  });

  it("keeps each request's settling boundary independent", async () => {
    const { interactionStamp, interactedSince } = await import("./user-interaction");
    const first = interactionStamp();
    settle();
    focus();
    const second = interactionStamp();
    settle();
    expect(interactedSince(first)).toBe(true);
    expect(interactedSince(second)).toBe(false);
  });

  it("ignores page-level focus, but counts nested focus redirected away from its own target", async () => {
    const { interactionStamp, interactedSince, focusWithoutInteraction } = await import("./user-interaction");
    const stamp = interactionStamp();
    settle();
    focus(document.body);
    expect(interactedSince(stamp)).toBe(false);
    const control = Object.assign(new EventTarget(), { focus: () => { focus(control); focus(); } });
    focusWithoutInteraction(control);
    expect(interactedSince(stamp)).toBe(true);
  });

  it("counts a key or pointer press after the stamp, never one before it", async () => {
    const { interactionStamp, interactedSince } = await import("./user-interaction");
    const stamp = interactionStamp();
    expect(interactedSince(stamp)).toBe(false);
    press("pointerdown", 150);
    expect(interactedSince(stamp)).toBe(true);
    now = 200;
    const later = interactionStamp();
    expect(interactedSince(later)).toBe(false);
    press("keydown", 250);
    expect(interactedSince(later)).toBe(true);
  });

  it("ignores presses before the first stamp and treats an absent stamp as uninterrupted", async () => {
    const { interactionStamp, interactedSince } = await import("./user-interaction");
    press("keydown", 50);
    expect(interactedSince(undefined)).toBe(false);
    now = 100;
    expect(interactedSince(interactionStamp())).toBe(false);
  });
});
