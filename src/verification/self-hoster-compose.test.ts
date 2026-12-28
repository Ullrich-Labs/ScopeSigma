import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
it("release services retain least privilege hardening", () => {
  const text = readFileSync("scripts/release/compose.yaml", "utf8");
  for (const service of ["app", "migrate", "operations"]) {
    const section = text.split(`  ${service}:\n`)[1]!.split(/\n  [a-z]+:/)[0]!;
    expect(section).toContain("cap_drop: [ALL]"); expect(section).toContain('security_opt: ["no-new-privileges:true"]');
    { expect(section).toContain("read_only: true"); expect(section).toContain("pids_limit: 512"); expect(section).toContain("tmpfs:"); }
  }
  expect(text).toContain("cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID]");
  expect(text.split("  postgres:\n")[1]!.split("  migrate:")[0]).toContain("no-new-privileges:true");
});
it("live pilot passes the trusted-proxy setting with an empty trust-nobody default (#182)", () => {
  const pilot = readFileSync("compose.pilot.yaml", "utf8");
  expect(pilot).toContain("      SCOPESIGMA_TRUSTED_PROXIES: ${SCOPESIGMA_TRUSTED_PROXIES-}\n");
  expect(pilot).toContain('      - "127.0.0.1:${PILOT_PORT:-3001}:3000"');
  expect(readFileSync("scripts/release/compose.yaml", "utf8")).toContain("SCOPESIGMA_TRUSTED_PROXIES: ${SCOPESIGMA_TRUSTED_PROXIES-}");
});
