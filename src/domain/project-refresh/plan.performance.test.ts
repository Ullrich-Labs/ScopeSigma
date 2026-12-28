import { expect, it } from "vitest";
import { F19_REFRESH_PLAN_BUDGET_MS } from "../../../tests/f19-budgets";
import { analyzeRefreshFile, fixtureIdentity, refreshFixture, sid } from "./fixtures";
import { planProjectRefresh } from "./plan";

it("plans 3,000 new refs against 5,000 items within two seconds", () => {
  const base = refreshFixture();
  base.scope!.children = Array.from({ length: 4999 }, (_, i) => ({ ref: sid(i + 10), type: "WORK_PACKAGE", title: `Item ${i}`, outlineCode: String(i) }));
  const local = structuredClone(base), fileDocument = structuredClone(base);
  fileDocument.scope!.children = Array.from({ length: 3000 }, (_, i) => ({ ref: `new-${i}`, type: "WORK_PACKAGE", title: `Item ${i}`, outlineCode: String(i) }));
  const identity = fixtureIdentity(base, local), file = analyzeRefreshFile(fileDocument), started = performance.now();
  const p = planProjectRefresh({ base, local, file, identity });
  const elapsed = performance.now() - started; console.info(`Refresh new-ref planner: ${elapsed.toFixed(1)} ms`);
  expect(elapsed).toBeLessThan(F19_REFRESH_PLAN_BUDGET_MS); expect(p.warnings.filter(w => w.rule === "W8")).toHaveLength(3000);
  expect(p.plan.scope).toHaveLength(7999); expect(p.errors.map(e => e.rule)).toEqual(["E13"]);
});
