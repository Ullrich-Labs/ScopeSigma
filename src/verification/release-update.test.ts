import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { platformCasesUnavailable } from "../../config/test-platform-selection";

const exec = promisify(execFile);
test("release update metadata, journals and state classification", async () => {
  const result = await exec(process.execPath, ["--test", "tests/release/update-metadata.test.mjs", "tests/release/update-e2e-candidates.test.mjs", "tests/release/update-e2e-fixture.test.mjs"], { timeout: 60_000 });
  expect(result.stdout).toContain("fail 0");
}, 70_000);
const platformCasesSkipped = platformCasesUnavailable("src/verification/release-update.test.ts", "updater and recovery CLI preflight (two cases)");
test.skipIf(platformCasesSkipped)("release update refuses unsafe plans before changing containers", async () => {
  const result = await exec("bash", ["tests/release/update-preflight.sh"], { timeout: 120_000 });
  for (const refusal of ["same version", "downgrade", "migration-prefix mismatch", "PostgreSQL major change", "unhealthy stack", "12 GiB plus", "Failure hooks require", "Backup copy must be a regular file", "ROLLED_BACK", "POSTGRES_DB in .env names a database other than scopesigma", "update refuses a retained non-default POSTGRES_DB before Docker; the default name passes"]) expect(result.stdout).toContain(`PASS: ${refusal}`);
}, 130_000);

test.skipIf(platformCasesSkipped)("release recovery CLI restore, status, interruption and rollback boundaries", async () => {
  const result = await exec("bash", ["tests/release/update-preflight.sh", "--recovery-only"], { timeout: 120_000 });
  for (const proof of ["confirmed restore", "changed role attributes", "before completed step 3", "concurrent status", "mid-step-4 SIGKILL", "after failed rollback", "without a synthetic failure"]) expect(result.stdout).toContain(proof);
}, 130_000);
