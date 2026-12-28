import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { platformCasesUnavailable } from "../../config/test-platform-selection";

const platformCasesSkipped = platformCasesUnavailable("src/verification/release-preflight.test.ts", "full release builder and installer preflight");

it("rejects invalid release builder requests before using Docker", () => {
  const result = spawnSync("bash", ["tests/release/preflight.sh", "--admission-only"], { encoding: "utf8", timeout: 10_000 });
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  expect(result.stdout).toContain("PASS: Missing tag");
});

// tests/release/preflight.sh stubs Docker and uses disposable OpenSSL keys.
// Running it here keeps the bundle builder and installer refusal cases inside the gate.
// The script runs many stubbed builds and installs; allow it the same minute as spawnSync.
it.skipIf(platformCasesSkipped)("passes the release builder and installer preflight cases, including the licence files (#81) and manifest v2 (#97)", { timeout: 60_000 }, () => {
  const result = spawnSync("bash", ["tests/release/preflight.sh"], { encoding: "utf8", timeout: 60_000 });
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  for (const line of [
    "PASS: bundle ships LICENSE and LICENSING.md, both checksummed",
    "PASS: installer copies LICENSE and LICENSING.md next to INSTALL.md",
    "PASS: Missing regular bundle file: LICENSE",
    "PASS: Missing regular bundle file: LICENSING.md",
    "PASS: installer refuses a missing, unlisted or altered licence file before installing",
    "PASS: env-defaults matches the installer keys, defaults, placeholders and secret generation",
    "PASS: successful install writes installation.json (mode 600, exact fields, no secrets or hostname)",
    "PASS: installer verifies release-common.sh against SHA256SUMS before sourcing it",
    "PASS: tagged bundle requires signing and verifies with the pinned disposable publisher key",
    "PASS: release version derivation and test-version validation",
    "PASS: strict SemVer validation, identical in builder and installer",
  ]) expect(result.stdout).toContain(line);
  for (const action of ["install", "update"]) {
    for (const scenario of ["missing-signature", "wrong-signer", "modified-archive", "substituted-archive", "wrong-archive-name", "wrong-publisher-key"]) {
      expect(result.stdout).toContain(`PASS: ${action} rejects ${scenario} before extraction, Docker or installation changes`);
    }
  }
});
