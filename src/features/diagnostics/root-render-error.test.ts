import { afterEach, expect, it, vi } from "vitest";
import { clientEventBatchSchema } from "@/contracts/diagnostics";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("installs root-layout capture before the shell mounts and sends one render failure", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async input =>
    String(input) === "/api/diagnostics/status"
      ? Response.json({ verbose: { on: false } })
      : new Response(null, { status: 202 }));
  const window = Object.assign(new EventTarget(), { fetch, localStorage: { getItem: () => null } });
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", Object.assign(new EventTarget(), {
    visibilityState: "visible",
    documentElement: { dataset: { signInMode: "unprotected-local" } },
  }));
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: vi.fn() });
  const { captureRootRenderError, recordRenderError } = await import("./capture");
  const error = new Error("private root-layout content");
  error.stack = "Error: private root-layout content\n at RootLayout (src/app/layout.tsx:12:3)";
  captureRootRenderError(error);
  const installedFetch = window.fetch;
  captureRootRenderError(error); // Strict Mode repeats effects.
  recordRenderError(error); // The route boundary can see the same error.
  expect(window.fetch).toBe(installedFetch);
  await vi.advanceTimersByTimeAsync(10000);
  const posts = fetch.mock.calls.filter(([url]) => url === "/api/diagnostics/client-events");
  expect(posts).toHaveLength(1);
  expect(posts[0]![1]).toMatchObject({ method: "POST", keepalive: true });
  const body = JSON.parse(String(posts[0]![1]!.body));
  expect(clientEventBatchSchema.safeParse(body).success).toBe(true);
  expect(body.events).toEqual([{
    clientTime: expect.any(String), action: "client.render_failed", level: "error", label: "Scope",
    errorName: "Error", errorStack: error.stack,
  }]);
  expect(body.events[0]).not.toHaveProperty("message");
  expect(body.events[0]).not.toHaveProperty("payload");
});
