import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
it("forbids diagnostics imports in every pure domain module", () => {
  for (const path of readdirSync("src/domain", { recursive: true })) {
    if (typeof path !== "string" || !/\.[cm]?[jt]sx?$/.test(path)) continue;
    expect(readFileSync(`src/domain/${path}`, "utf8"), path).not.toMatch(/(?:from\s*|import\s*\(|require\s*\()["'][^"']*diagnostics/);
  }
});

it("wraps every API route handler in the shared diagnostic summary", () => {
  for (const path of readdirSync("src/app/api", { recursive: true })) {
    if (typeof path !== "string" || !path.endsWith("route.ts")) continue;
    expect(readFileSync(`src/app/api/${path}`, "utf8"), path).toContain("withDiagnostics(");
  }
});
