import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { childEnvironment } from "../../scripts/ops/child-environment";

const hostname = "127.0.0.1";

/**
 * Playwright's API agent can keep an idle socket until the context closes.
 * Every standalone server a browser test starts outlasts the longest browser
 * test (10 minutes), so the server's idle close cannot race a later request
 * reusing that socket (#394).
 */
export const BROWSER_SERVER_KEEP_ALIVE_TIMEOUT = "660000";

export async function expectBrowserPortFree(port: number): Promise<void> {
  const socket = createConnection({ host: hostname, port });
  const timeout = AbortSignal.timeout(1_000);
  try {
    await once(socket, "connect", { signal: timeout });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ECONNREFUSED") return;
    if (timeout.aborted) {
      throw new Error(`Timed out checking whether ${hostname}:${port} is free.`, { cause: error });
    }
    throw error;
  } finally {
    socket.destroy();
  }
  throw new Error(`A server is already listening on ${hostname}:${port}.`);
}

async function waitForServer(serverProcess: ChildProcess, url: string): Promise<Response> {
  const deadline = Date.now() + 120_000;

  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null || serverProcess.signalCode !== null) {
      throw new Error(`Next.js test server exited early with ${serverProcess.exitCode ?? serverProcess.signalCode}.`);
    }

    try {
      const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(2_000) });
      if (response.status < 500) {
        return response;
      }
      await response.body?.cancel();
    } catch {
      // The server is still starting.
    }

    await delay(200);
  }

  throw new Error(`Timed out waiting for ${url}.`);
}

export async function stopBrowserServer(serverProcess: ChildProcess): Promise<void> {
  if (serverProcess.exitCode !== null || serverProcess.signalCode !== null || serverProcess.pid === undefined) {
    return;
  }

  const timeout = new AbortController();
  const stopped = once(serverProcess, "exit", { signal: timeout.signal });
  const forceStop = setTimeout(() => serverProcess.kill("SIGKILL"), 5_000);
  const stopDeadline = setTimeout(() => timeout.abort(), 10_000);
  try {
    if (process.platform === "win32") {
      const taskKill = spawn(
        "taskkill",
        ["/pid", String(serverProcess.pid), "/T", "/F"],
        { stdio: "ignore", windowsHide: true },
      );
      taskKill.once("error", () => serverProcess.kill("SIGKILL"));
    } else {
      serverProcess.kill("SIGTERM");
    }
    await stopped;
  } catch (error) {
    if (timeout.signal.aborted) {
      throw new Error(`Timed out stopping browser server PID ${serverProcess.pid} after SIGKILL.`, { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(forceStop);
    clearTimeout(stopDeadline);
  }
}

export function spawnBrowserServer(databaseUrl: string, port: number, clientEventWorkers = "", signInEnv: Record<string, string> = {}) {
  return spawn(
    process.execPath,
    ["--require", resolve(".next/standalone/.server-hooks/node-response-headers.js"), resolve(".next/standalone/server.js")],
    {
      cwd: process.cwd(),
      env: {
        ...childEnvironment(),
        SCOPESIGMA_SIGN_IN: "unprotected-local",
        ...signInEnv,
        SCOPESIGMA_ADMIN_PASSWORD_HASH: "",
        PURGE_DATABASE_URL: "",
        DATABASE_URL: databaseUrl,
        HOSTNAME: hostname,
        PLAYWRIGHT_TEST: "1",
        SCOPESIGMA_E2E_CLIENT_EVENT_WORKERS: clientEventWorkers,
        KEEP_ALIVE_TIMEOUT: BROWSER_SERVER_KEEP_ALIVE_TIMEOUT,
        PORT: String(port),
      },
      stdio: "inherit",
      windowsHide: true,
    },
  );
}

// A redirect as the first request catches startup hooks that register lazily.
export async function expectBrowserServerReady(serverProcess: ChildProcess, port: number): Promise<void> {
  const first = await waitForServer(serverProcess, `http://${hostname}:${port}//admin`);
  assert.equal(first.status, 308);
  assert.equal(first.headers.get("location"), "/admin");
  assert.ok(first.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"));
  assert.equal(first.headers.get("x-frame-options"), "DENY");
  await first.text();
  console.log(`First served response on ${port}: //admin 308 /admin with both anti-framing headers.`);
}
