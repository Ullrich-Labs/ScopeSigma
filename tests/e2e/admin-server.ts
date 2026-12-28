import { browserGroupDatabaseUrl } from "../../src/verification/browser-isolation";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { childEnvironment } from "../../scripts/ops/child-environment";
import { purgeRoleConnection } from "../../scripts/ops/application-role";
import { stopAdminProcess, waitForAdminHealth } from "./admin-process";
import { BROWSER_SERVER_KEEP_ALIVE_TIMEOUT } from "./standalone-server";

/** Real standalone processes, with install-time configuration; no configuration endpoint. */
export async function startAdminServer(hash: string, port = 3101, purgeUrl = purgeRoleConnection(browserGroupDatabaseUrl(process.env.E2E_DATABASE_URL!, "project-admin"))) {
  const output: string[] = [];
  const started = performance.now();
  const stage = (name: string) => output.push(`admin-server ${name}: ${(performance.now() - started).toFixed(0)} ms\n`);
  const server = spawn(process.execPath, ["--require", resolve(".next/standalone/.server-hooks/node-response-headers.js"),
    resolve(".next/standalone/server.js")], {
    env: { ...childEnvironment(), DATABASE_URL: browserGroupDatabaseUrl(process.env.E2E_APP_DATABASE_URL!, "project-admin"),
      PURGE_DATABASE_URL: purgeUrl, SCOPESIGMA_ADMIN_PASSWORD_HASH: hash,
      HOSTNAME: "127.0.0.1", PORT: String(port), PLAYWRIGHT_TEST: "1",
      KEEP_ALIVE_TIMEOUT: BROWSER_SERVER_KEEP_ALIVE_TIMEOUT }, stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", value => output.push(String(value))); server.stderr.on("data", value => output.push(String(value)));
  const base = `http://127.0.0.1:${port}`;
  server.once("spawn", () => stage("spawned"));
  server.once("exit", () => stage("exited"));
  try {
    await waitForAdminHealth(server, base);
    stage("healthy");
  } catch (error) {
    await stopAdminProcess(server).catch(() => undefined);
    throw error;
  }
  return { base, logs: () => output.join(""), stop: async () => {
    stage("stopping");
    await stopAdminProcess(server);
  } };
}
