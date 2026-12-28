import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { stopAdminProcess, waitForAdminHealth } from "../../tests/e2e/admin-process";

afterEach(() => vi.restoreAllMocks());

it("surfaces the real spawn error without probing health", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  const child = spawn("/nonexistent/scopesigma-admin-verification-server");
  try {
    await expect(waitForAdminHealth(child, "http://test.invalid")).rejects.toMatchObject({
      code: "ENOENT", message: expect.stringContaining("scopesigma-admin-verification-server"),
    });
    expect(fetch).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it("reaps an immediately terminating server and accepts an already signalled exit", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000); console.log('ready')"], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    await once(child.stdout!, "data");
    await stopAdminProcess(child);
    expect(child.signalCode).toBe("SIGTERM");
    await stopAdminProcess(child);
  } finally { child.kill("SIGKILL"); }
});

it("reaps a server ignoring SIGTERM and fails explicitly on forced cleanup", async () => {
  const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('ready')"], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    await once(child.stdout!, "data");
    await expect(stopAdminProcess(child, 25)).rejects.toThrow("required SIGKILL");
    expect(child.signalCode).toBe("SIGKILL");
  } finally { child.kill("SIGKILL"); }
});

it("aborts an unresponsive health probe within the startup deadline", async () => {
  const aborted: boolean[] = [];
  vi.stubGlobal("fetch", vi.fn((_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
    options.signal!.addEventListener("abort", () => { aborted.push(true); reject(options.signal!.reason); });
  })));
  try {
    await expect(waitForAdminHealth({ exitCode: null, signalCode: null, pid: 1 } as ChildProcess, "http://test.invalid", 40, 20)).rejects.toThrow("startup deadline");
    expect(aborted.length).toBeGreaterThan(0);
  } finally { vi.unstubAllGlobals(); }
});

it("rejects a server that died by signal instead of accepting another process's health", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  try {
    await expect(waitForAdminHealth({ exitCode: null, signalCode: "SIGTERM", pid: 1 } as ChildProcess, "http://test.invalid")).rejects.toThrow("exited before health");
    expect(fetch).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});
