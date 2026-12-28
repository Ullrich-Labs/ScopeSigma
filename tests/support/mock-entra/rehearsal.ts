import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startMockEntra } from "./server";

async function run() {
  const [origin, port, claimsDirectory, outputDirectory] = process.argv.slice(2);
  if (!origin || !/^https:\/\/127\.0\.0\.1:34[0-9]{2}$/.test(origin) ||
      !/^34[0-9]{2}$/.test(port ?? "") || !claimsDirectory || !path.isAbsolute(claimsDirectory) || !outputDirectory || !path.isAbsolute(outputDirectory)) {
    throw new Error("Provide a disposable HTTPS origin, mock port and absolute claims and output directories.");
  }
  const mock = await startMockEntra(origin, { port: Number(port) });
  const settings = {
    ...mock.environment,
    owner: { tenantId: mock.tenantId, objectId: mock.objectId, sid: mock.sid },
  };
  const settingsPath = path.join(outputDirectory, "mock-settings.json");
  const pending = settingsPath + ".pending";
  writeFileSync(pending, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  renameSync(pending, settingsPath);

  const claimsPath = path.join(claimsDirectory, "claims.json");
  function loadClaims() {
    try {
      const claims: unknown = JSON.parse(readFileSync(claimsPath, "utf8"));
      if (!claims || typeof claims !== "object" || Array.isArray(claims)) throw new Error("Expected a claims object.");
      mock.faults.claims = claims as Record<string, unknown>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      delete mock.faults.claims;
    }
  }
  loadClaims();
  const timer = setInterval(() => {
    try {
      loadClaims();
    } catch {
      console.error("Invalid private claims.json. Stopping the mock provider.");
      process.exit(1);
    }
  }, 250);
  const stop = () => {
    clearInterval(timer);
    void mock.stop();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

void run().catch(() => {
  console.error("Mock Entra rehearsal driver could not start.");
  process.exit(1);
});
