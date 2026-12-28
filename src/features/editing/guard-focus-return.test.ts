import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// After the guard continues a transition, focus returns to the control that asked for it; the guard's own bridge focus
// never counts as a user move, the page body never keeps focus and a user's key press always wins (#566, #787).
describe("guard focus return", () => {
  let now = 0;
  let frames: Array<() => void>;
  let win: EventTarget;
  const doc = { body: null as unknown as Control, activeElement: null as Control | null, selectors: new Map<string, Control>(),
    querySelector(selector: string) { return this.selectors.get(selector) ?? null; } };

  class Control extends EventTarget {
    shown = true;
    disabled = false;
    constructor(readonly name: string) { super(); }
    get isConnected() { return this.shown; }
    getClientRects() { return this.shown ? [{}] : []; }
    matches(selector: string) { return selector === ":disabled" && this.disabled; }
    closest() { return null; }
    focus() {
      now += 1;
      doc.activeElement = this;
      const event = new Event("focusin");
      Object.defineProperty(event, "target", { value: this });
      win.dispatchEvent(event);
    }
  }

  const frame = () => { now += 16; frames.splice(0).forEach(callback => callback()); };
  const setup = async () => {
    const interaction = await import("@/features/shell/user-interaction");
    const { focusRequester } = await import("./guard-focus-return");
    const tab = new Control("tab");
    doc.selectors.set('.primary-nav [aria-pressed="true"]', tab);
    const requester = new Control("requester");
    return { ...interaction, focusRequester, tab, requester };
  };

  beforeEach(() => {
    vi.resetModules();
    now = 100;
    frames = [];
    win = new EventTarget();
    doc.body = new Control("body");
    doc.activeElement = doc.body;
    doc.selectors.clear();
    vi.stubGlobal("Element", Control);
    vi.stubGlobal("HTMLElement", Control);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", win);
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => { frames.push(callback); });
    vi.stubGlobal("performance", { now: () => now });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("returns to the requester after the bridge had to be placed again in a later frame", async () => {
    const { focusRequester, interactionStamp, tab, requester } = await setup();
    requester.disabled = true;
    const stamp = interactionStamp();
    focusRequester(requester as unknown as HTMLElement, false, stamp);
    expect(doc.activeElement).toBe(tab);
    // The tab re-renders and drops focus to the page; the guard bridges with it again.
    doc.activeElement = doc.body;
    frame();
    expect(doc.activeElement).toBe(tab);
    requester.disabled = false;
    frame();
    expect(doc.activeElement).toBe(requester);
  });

  it("also returns to the requester when the bridge is the guard's row-return fallback", async () => {
    const { focusRequester, interactionStamp, tab, requester } = await setup();
    requester.disabled = true;
    const stamp = interactionStamp();
    focusRequester(requester as unknown as HTMLElement, true, stamp);
    doc.activeElement = doc.body;
    frame();
    expect(doc.activeElement).toBe(tab);
    requester.disabled = false;
    frame();
    expect(doc.activeElement).toBe(requester);
  });

  it("never leaves focus on the page body while the requester is unusable", async () => {
    const { focusRequester, interactionStamp, tab, requester } = await setup();
    requester.shown = false;
    focusRequester(requester as unknown as HTMLElement, false, interactionStamp());
    expect(doc.activeElement).toBe(tab);
    doc.activeElement = doc.body;
    frame();
    frame();
    expect(doc.activeElement).toBe(tab);
  });

  it("stands down after a user key press, even after re-bridging", async () => {
    const { focusRequester, interactionStamp, tab, requester } = await setup();
    requester.disabled = true;
    const stamp = interactionStamp();
    focusRequester(requester as unknown as HTMLElement, false, stamp);
    doc.activeElement = doc.body;
    frame();
    now += 1;
    win.dispatchEvent(new Event("keydown"));
    requester.disabled = false;
    frame();
    expect(doc.activeElement).toBe(tab);
  });

  it("stands down after the user moves focus to another control", async () => {
    const { focusRequester, interactionStamp, requester } = await setup();
    requester.disabled = true;
    const stamp = interactionStamp();
    focusRequester(requester as unknown as HTMLElement, false, stamp);
    doc.activeElement = doc.body;
    frame();
    const other = new Control("other");
    other.focus();
    requester.disabled = false;
    frame();
    expect(doc.activeElement).toBe(other);
  });
});
