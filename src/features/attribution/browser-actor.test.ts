import { afterEach, describe, expect, it, vi } from "vitest";

async function setup(stored: string | null = null, blocked = false) {
  vi.resetModules();
  const storage = {
    getItem: vi.fn(() => { if (blocked) throw new Error("blocked"); return stored; }),
    setItem: vi.fn((_key: string, value: string) => { if (blocked) throw new Error("blocked"); stored = value; }),
    removeItem: vi.fn(() => { if (blocked) throw new Error("blocked"); stored = null; }),
  };
  const target = new EventTarget();
  vi.stubGlobal("window", { localStorage: storage, addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target) });
  return { api: await import("./browser-actor"), storage };
}
afterEach(() => vi.unstubAllGlobals());
describe("browser local attribution", () => {
  it("requires a valid name, keeps keys for profile-only edits, and never sends optional details", async () => {
    const { api, storage } = await setup();
    expect(api.browserActorHeaders()).toEqual({});
    const profile = { displayName: "  Zoë 工程  ", email: " zoe@example.test ", initials: " Z " };
    api.setBrowserProfile(profile);
    const first = api.getBrowserActor()!;
    expect(first.actorKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(first).toMatchObject({ email: "zoe@example.test", initials: "Z" });
    expect(api.browserActorHeaders()).toEqual({ "X-ScopeSigma-Actor-Key": first.actorKey, "X-ScopeSigma-Actor-Name": encodeURIComponent("Zoë 工程") });
    expect(JSON.parse(storage.setItem.mock.calls[0]![1])).toEqual(first);
    api.setBrowserProfile(profile); expect(api.getBrowserActor()).toBe(first);
    api.setBrowserProfile({ ...profile, initials: "ZG", email: "other@example.test" });
    expect(api.getBrowserActor()?.actorKey).toBe(first.actorKey);
    api.setBrowserProfile({ ...profile, displayName: "Another name" });
    expect(api.getBrowserActor()!.actorKey).not.toBe(first.actorKey);
    const before = api.getBrowserActor();
    for (const invalid of [{ ...profile, displayName: " " }, { ...profile, email: "bad" }, { ...profile, initials: "123456789" }]) {
      expect(() => api.setBrowserProfile(invalid)).toThrow(); expect(api.getBrowserActor()).toBe(before);
    }
  });
  it("keeps attribution usable without storage and notifies the shell", async () => {
    const { api } = await setup(null, true);
    const changed = vi.fn(); const unsubscribe = api.subscribeBrowserActor(changed);
    api.setBrowserProfile({ displayName: "Memory name", email: "", initials: "" });
    expect(api.getBrowserActor()?.displayName).toBe("Memory name"); expect(changed).toHaveBeenCalledTimes(1);
    expect(api.browserActorHeaders()["X-ScopeSigma-Actor-Name"]).toBe("Memory%20name");
    unsubscribe();
  });
  it.each(["{broken", '{"actorKey":"bad","displayName":"Name"}', "null"])("ignores corrupt storage %s", async value => {
    const { api } = await setup(value); expect(api.getBrowserActor()).toBeNull();
  });
  it("restores a validated name and key", async () => {
    const saved = { actorKey: crypto.randomUUID(), displayName: "Saved name" };
    const { api } = await setup(JSON.stringify(saved)); expect(api.getBrowserActor()).toEqual({ ...saved, email: "", initials: "" });
  });
});
