import { afterEach, describe, expect, it, vi } from "vitest";

async function setup(stored: string | null = null, blocked = false) {
  vi.resetModules();
  const target = new EventTarget();
  const storage = { getItem: vi.fn(() => { if (blocked) throw new Error("blocked"); return stored; }),
    setItem: vi.fn((_key: string, value: string) => { if (blocked) throw new Error("blocked"); stored = value; }) };
  vi.stubGlobal("window", { localStorage: storage, addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target), dispatchEvent: target.dispatchEvent.bind(target) });
  const api = await import("./shortcuts-preference");
  return { api, storage, external(value: string | null, key: string | null = api.shortcutsStorageKey) {
    stored = value; target.dispatchEvent(Object.assign(new Event("storage"), { key }));
  } };
}
afterEach(() => vi.unstubAllGlobals());

describe("single-key shortcuts browser preference", () => {
  it("defaults on and parses only off as disabled", async () => {
    const { api } = await setup();
    expect(api.getShortcuts()).toBe(true);
    for (const value of [null, "on", "invalid", "false", ""]) expect(api.parseShortcuts(value)).toBe(true);
    expect(api.parseShortcuts("off")).toBe(false);
  });
  it("persists on/off and notifies same-page subscribers", async () => {
    const { api, storage } = await setup();
    const changed = vi.fn(), unsubscribe = api.subscribeShortcuts(changed);
    api.setShortcuts(false); expect(api.getShortcuts()).toBe(false);
    expect(storage.setItem).toHaveBeenLastCalledWith("scopesigma.shortcuts.v1", "off");
    api.setShortcuts(true); expect(api.getShortcuts()).toBe(true);
    expect(storage.setItem).toHaveBeenLastCalledWith("scopesigma.shortcuts.v1", "on");
    expect(changed).toHaveBeenCalledTimes(2);
    unsubscribe(); api.setShortcuts(false); expect(changed).toHaveBeenCalledTimes(2);
  });
  it("syncs other tabs and storage clearing, ignoring unrelated events", async () => {
    const { api, external } = await setup("off");
    expect(api.getShortcuts()).toBe(false);
    const changed = vi.fn(), unsubscribe = api.subscribeShortcuts(changed);
    external("on"); expect(changed).toHaveBeenCalledTimes(1); expect(api.getShortcuts()).toBe(true);
    external("off"); expect(changed).toHaveBeenCalledTimes(2); expect(api.getShortcuts()).toBe(false);
    external(null, null); expect(changed).toHaveBeenCalledTimes(3); expect(api.getShortcuts()).toBe(true);
    external(null, "other"); expect(changed).toHaveBeenCalledTimes(3);
    unsubscribe(); external("off"); expect(changed).toHaveBeenCalledTimes(3);
  });
  it("keeps the switch usable for the current page when storage is blocked", async () => {
    const { api } = await setup(null, true);
    api.setShortcuts(false); expect(api.getShortcuts()).toBe(false);
    api.setShortcuts(true); expect(api.getShortcuts()).toBe(true);
  });
});
