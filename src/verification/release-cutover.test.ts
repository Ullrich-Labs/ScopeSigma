import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

// #374: the 10-CPU gate VM took 37.4 s with synthetic CPU load and hit the
// former 60 s limit in a full gate. The secondary gate host took 49–53 s.
// Allow twice the observed 60 s cutoff for both the test and its subprocess.
const CUTOVER_TIMEOUT_MS = 120_000;

// Stateful Docker stub only; the real-Docker rehearsal remains opt-in.
it("passes cutover, rollback, site lock and subsequent updater preflight", { timeout: CUTOVER_TIMEOUT_MS }, () => {
  const result = spawnSync("bash", ["tests/release/cutover-stub.sh"], { encoding: "utf8", timeout: CUTOVER_TIMEOUT_MS });
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  for (const line of ["PASS: update.sh preflight accepts cut-over project", "PASS: update identity accepts cut-over installation", "PASS: served cutover shares SITE_SHIP_LOCK", "PASS: legacy port aliases map once", "PASS: served layout refuses a missing site file or SITE_SHIP_LOCK before Docker access", "PASS: early config-validation failure removes env-target and target-config.json", "PASS: stub failure after migrate rolls back", "PASS: stub data drift after migrate refuses before the app starts", "PASS: stub verified backup is taken after the old writers stop", "PASS: stub role passwords are sent as SCRAM verifiers", "PASS: stub non-ASCII role passwords (U+200B, U+0340, U+00E4, TAB) refused in preflight", "PASS: update identity points old ScopeDelta .env keys to the v0.4.0 cutover"]) expect(result.stdout).toContain(line);
  for (const line of ["PASS: release Compose file passes preflight for a suffixed database", "PASS: release Compose file refuses a POSTGRES_DB mismatch before any stop, also in dry run", "PASS: stub environment POSTGRES_DB that does not match the running database refuses before any change", "PASS: stub POSTGRES_DB mismatch refuses in dry run too", "PASS: stub stale or old-database *DATABASE_URL values refuse before any lock, state or stop, also in dry run"]) expect(result.stdout).toContain(line);
});
