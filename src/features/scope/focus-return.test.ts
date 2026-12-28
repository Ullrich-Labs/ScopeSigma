import { describe, expect, it } from "vitest";
import { returnFocus, type FocusReturnEnv, type FocusReturnOutcome } from "./focus-return";

/** A fake control: focusing it makes it the active element (and reports a focus move, like `focusin`). */
class Control {
  connected = true;
  rendered = true;
  disabled = false;
  constructor(readonly name: string, private readonly page: FakePage) {}
  focus() { if (!this.page.modal) this.page.setActive(this); }
}

/** A fake page with a manual frame queue and clock (16 ms per frame). */
class FakePage {
  time = 0;
  private queue: Array<() => void> = [];
  activeControl: Control | null = null;
  handlers: { interaction(): void; focusIn(target: Control | null): void } | null = null;
  launcher: Control | null = null;
  replacement: Control | null = null;
  rowControl: Control | null = null;
  toggle: Control;
  search: Control;
  outcome: FocusReturnOutcome | null = null;
  /** An open modal dialog: the page is inert, so focus calls on page controls do nothing. */
  modal = false;
  constructor() { this.toggle = this.control("toggle"); this.search = this.control("search"); }
  control(name: string) { return new Control(name, this); }
  setActive(control: Control | null) { this.activeControl = control; this.handlers?.focusIn(control); }
  /** A focused control that becomes disabled or is removed drops focus to the page (no focus event). */
  disable(control: Control) { control.disabled = true; if (this.activeControl === control) this.activeControl = null; }
  remove(control: Control) { control.connected = false; if (this.activeControl === control) this.activeControl = null; }
  frames(count: number) { for (let index = 0; index < count; index++) { this.time += 16; const due = this.queue; this.queue = []; due.forEach(callback => callback()); } }
  until(ms: number) { while (this.time < ms) this.frames(1); }
  get pendingFrames() { return this.queue.length; }
  env(): FocusReturnEnv<Control> {
    const shown = (control: Control) => control.connected && control.rendered;
    return {
      frame: callback => { this.queue.push(callback); },
      now: () => this.time,
      active: () => this.activeControl && this.activeControl.connected ? this.activeControl : null,
      launchers: () => [this.launcher, this.replacement],
      row: () => this.rowControl,
      fallbacks: () => [this.toggle, this.search],
      usable: control => shown(control) && !control.disabled,
      pending: control => shown(control) && control.disabled,
      blocked: () => this.modal,
      listen: handlers => { this.handlers = handlers; return () => { this.handlers = null; }; },
    };
  }
  start(options = { waitMs: 4_000, holdMs: 10_000, rowFrames: 6 }) {
    return returnFocus(this.env(), options, outcome => { this.outcome = outcome; });
  }
}

describe("focus return after an editor session (ADR-075 §5.3)", () => {
  it("focuses an enabled launcher in the first frame and holds it through the post-save refresh", () => {
    const page = new FakePage();
    page.launcher = page.control("Change");
    page.start();
    page.frames(1);
    expect(page.activeControl).toBe(page.launcher);
    // The refresh disables the launcher: the browser drops focus to the page.
    page.disable(page.launcher);
    page.frames(20);
    expect(page.activeControl).toBeNull();
    page.launcher.disabled = false;
    page.frames(1);
    expect(page.activeControl).toBe(page.launcher);
    page.until(10_100);
    expect(page.outcome).toBe("launcher");
    expect(page.pendingFrames).toBe(0);
  });

  it("waits for a disabled launcher and focuses it once enabled within the waiting time", () => {
    const page = new FakePage();
    page.launcher = page.control("Change");
    page.launcher.disabled = true;
    page.rowControl = page.control("row");
    page.start();
    page.until(2_000);
    expect(page.activeControl).toBeNull();
    page.launcher.disabled = false;
    page.frames(1);
    expect(page.activeControl).toBe(page.launcher);
  });

  it("stops waiting after waitMs and falls back to the row, not to a launcher enabled later", () => {
    const page = new FakePage();
    page.launcher = page.control("Change");
    page.launcher.disabled = true;
    page.rowControl = page.control("row");
    page.start();
    page.until(4_100);
    expect(page.activeControl).toBe(page.rowControl);
    expect(page.outcome).toBe("row");
    page.launcher.disabled = false;
    page.frames(10);
    expect(page.activeControl).toBe(page.rowControl);
  });

  it("never takes focus back from a control the user or assistive technology moved to (no key events) while holding", () => {
    const page = new FakePage();
    page.launcher = page.control("Change");
    const search = page.control("Search");
    page.start();
    page.frames(1);
    expect(page.activeControl).toBe(page.launcher);
    search.focus();
    expect(page.outcome).toBe("cancelled");
    page.disable(page.launcher);
    page.launcher.disabled = false;
    page.frames(30);
    expect(page.activeControl).toBe(search);
  });

  it("never focuses the launcher after focus moved elsewhere during the waiting phase", () => {
    const page = new FakePage();
    page.launcher = page.control("Change");
    page.launcher.disabled = true;
    page.start();
    page.frames(3);
    const tab = page.control("Plan tab");
    tab.focus();
    page.launcher.disabled = false;
    page.frames(30);
    expect(page.activeControl).toBe(tab);
    expect(page.outcome).toBe("cancelled");
  });

  it("is cancelled by a key or pointer press before any focus attempt", () => {
    const page = new FakePage();
    page.launcher = page.control("Change");
    page.launcher.disabled = true;
    page.rowControl = page.control("row");
    page.start();
    page.frames(2);
    page.handlers!.interaction();
    page.launcher.disabled = false;
    page.until(6_000);
    expect(page.activeControl).toBeNull();
    expect(page.outcome).toBe("cancelled");
  });

  it("follows a remounted launcher (data-launcher replacement) while holding", () => {
    const page = new FakePage();
    page.launcher = page.control("Edit item");
    page.start();
    page.frames(1);
    expect(page.activeControl).toBe(page.launcher);
    page.remove(page.launcher);
    const replacement = page.control("Edit item (remounted)");
    replacement.disabled = true;
    page.replacement = replacement;
    page.frames(5);
    expect(page.activeControl).toBeNull();
    replacement.disabled = false;
    page.frames(1);
    expect(page.activeControl).toBe(replacement);
  });

  it("stops holding at the deadline: a later drop is not repaired", () => {
    const page = new FakePage();
    page.launcher = page.control("Change");
    page.start();
    page.frames(1);
    page.until(10_050);
    expect(page.outcome).toBe("launcher");
    page.disable(page.launcher);
    page.launcher.disabled = false;
    page.frames(10);
    expect(page.activeControl).toBeNull();
  });

  it("overrides an automatic rescue made before the first frame, then treats later moves as the user's", () => {
    const page = new FakePage();
    page.launcher = page.control("Edit estimate");
    page.launcher.disabled = true;
    page.start();
    // The session end's own rescue (for example the full-width view focusing the active tab).
    const rescue = page.control("Calculation tab");
    rescue.focus();
    page.frames(1);
    expect(page.outcome).toBeNull();
    page.launcher.disabled = false;
    page.frames(1);
    expect(page.activeControl).toBe(page.launcher);
  });

  it("uses the Details toggle only when focus is on the page, and keeps a rescued control otherwise", () => {
    const page = new FakePage();
    page.start();
    page.frames(10);
    expect(page.activeControl).toBe(page.toggle);
    expect(page.outcome).toBe("fallback");

    const other = new FakePage();
    const rescue = other.control("Back to grid");
    other.start();
    rescue.focus();
    other.frames(10);
    expect(other.activeControl).toBe(rescue);
    expect(other.outcome).toBe("none");
  });

  it("skips disabled fallbacks and focuses Search", () => {
    const page = new FakePage();
    page.toggle.disabled = true;
    page.start();
    page.frames(10);
    expect(page.activeControl).toBe(page.search);
  });

  it("waits while a modal dialog blocks the page, then focuses the row once it closes (R3 follow-up a)", () => {
    const page = new FakePage();
    page.rowControl = page.control("row");
    const guardButton = page.control("Keep editing");
    page.activeControl = guardButton;
    page.modal = true;
    page.start();
    page.frames(5);
    // A focus call now would be swallowed by the inert page; nothing is attempted and nothing is reported yet.
    expect(page.activeControl).toBe(guardButton);
    expect(page.outcome).toBeNull();
    // The guard dialog goes: its button is removed and focus falls to the page.
    page.modal = false;
    page.remove(guardButton);
    page.frames(1);
    expect(page.activeControl).toBe(page.rowControl);
    expect(page.outcome).toBe("row");
  });

  it("gives up without focusing anything when the modal dialog outlasts the waiting time", () => {
    const page = new FakePage();
    page.rowControl = page.control("row");
    page.modal = true;
    page.start();
    page.until(4_100);
    expect(page.outcome).toBe("none");
    page.modal = false;
    page.frames(3);
    expect(page.activeControl).toBeNull();
    expect(page.pendingFrames).toBe(0);
  });
});
