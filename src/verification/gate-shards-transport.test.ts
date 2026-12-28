import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

// The 37-case offline suite took about 19 s on the host with Python's quiet flag.
// Keep the 60 s wrapper timeout for additional contention in the full gate.
const transportSuiteTimeoutMs = 60_000;

it("propagates stubbed SSH and local failures and combines once without posting from a shard", () => {
  expect(() => execFileSync("python3", ["-B", "scripts/dev/gate-shards-transport-test.py"], { stdio: "pipe", env: { ...process.env, COMPOSE_PROJECT_NAME: undefined } })).not.toThrow();
}, transportSuiteTimeoutMs);
