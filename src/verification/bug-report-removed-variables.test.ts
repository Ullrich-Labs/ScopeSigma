import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { REMOVED_BUG_REPORT_VARIABLES } from "@/config/bug-report-removed";

/**
 * #206 / D-170: the four removed bug-report variables are named only by the one-time deprecation warning
 * (the shared constant, used by the config check and the catalogue message), its tests and the build-output scan in the bug-report browser spec. Docs keep history.
 */
const ALLOWED = new Set(["src/config/bug-report-removed.ts", "src/config/bug-report.test.ts", "src/verification/bug-report-removed-variables.test.ts", "tests/e2e/bug-report.spec.ts"]);
const ROOTS = ["src", "scripts", "config", "tests", "compose.yaml", "compose.pilot.yaml", ".env.example", "Dockerfile", "package.json"];
const walk = (path: string): string[] => {
  let stats; try { stats = statSync(path); } catch { return []; }
  if (!stats.isDirectory()) return [path];
  return readdirSync(path).filter(name => name !== "node_modules" && !name.startsWith(".next")).flatMap(name => walk(join(path, name)));
};

it("names the removed bug-report variables only in the deprecation constant and its tests", () => {
  const offenders = ROOTS.flatMap(walk).filter(file => !ALLOWED.has(file)).filter(file => {
    const text = readFileSync(file, "latin1");
    return REMOVED_BUG_REPORT_VARIABLES.some(name => text.includes(name));
  });
  expect(offenders).toEqual([]);
});
