import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

// The full Python suite takes about 32 seconds on slower gate hosts.
it("checks the Wave orchestration commands with stubbed git and gh", () => {
  expect(() => execFileSync("python3", ["-B", "-m", "unittest", "discover", "-s", "scripts/dev/wave", "-v"], {
    stdio: "pipe",
  })).not.toThrow();
}, 120_000);
