import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("checks F-14 approvals and evidence with synthetic image exports", () => {
  expect(() => execFileSync("python3", ["-I", "-B", "tests/fixtures/deploy-scripts/f14-test.py"], { stdio: "pipe" })).not.toThrow();
});
