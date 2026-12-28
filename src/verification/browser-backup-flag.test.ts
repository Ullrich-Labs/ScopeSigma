import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// #382: both consumers select the backup group by its freshServerPerTest flag,
// never by the group name, so a rename that keeps the flag keeps them working.
const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

it("global setup skips per-test servers by flag and has no backup group literal", () => {
  // Safety contract: global setup leaves per-test servers to their own group even when the backup group is renamed.
  const source = read("tests/e2e/global-setup.ts");
  expect(source).toMatch(/\bgroup\.freshServerPerTest\b/);
  expect(source).not.toMatch(/["'`]backup["'`]/);
});

it("the backup spec finds its group by flag, not by name", () => {
  // Safety contract: the backup test still gets an isolated server after its group is renamed.
  const source = read("tests/e2e/download-backup.spec.ts");
  expect(source).toMatch(/isolatedBrowserGroups\.find\(\s*group\s*=>\s*group\.freshServerPerTest\s*\)/);
  expect(source).not.toMatch(/\.name\s*===\s*["'`]backup["'`]/);
});
