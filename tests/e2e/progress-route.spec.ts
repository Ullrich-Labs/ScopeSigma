import { expect, test } from "./base-test";
import type { ProgressResponse } from "../../src/contracts/progress";

test("local readers can choose a saved plan or see that there is no baseline", { tag: "@smoke" }, async ({ request }) => {
  const projects: Array<{ id: string; code: string }> = await (await request.get("/api/projects")).json();
  const project = projects.find(item => item.code === "DEMO-M5")!;
  const withoutBaseline = projects.find(item => item.code === "DEMO-PLAN")!;
  const path = `/api/projects/${project.id}/progress?today=2026-11-29`;
  const latest = await request.get(path);
  expect(latest.status()).toBe(200);
  const ready: ProgressResponse = await latest.json();
  expect(ready.status).toBe("READY");
  if (ready.status !== "READY") throw new Error("The comparison demo requires two baselines.");
  expect(ready.baseline).toEqual(ready.baselines[0]);
  expect(ready.figures.totals.plannedHours).toBe("419");
  expect(ready.figures.statusDate).toBe("2026-11-20");
  const addedPackage = ready.figures.phases.flatMap(phase => phase.rows)
    .find(item => item.title === "Synthetic added safety verification");
  expect(addedPackage).toMatchObject({ plannedHours: "20" });
  // Rows never go deeper than level 3, and each phase's level 1 rows add up to the phase.
  for (const phase of ready.figures.phases) {
    expect(phase.rows.every(row => row.level >= 1 && row.level <= 3)).toBe(true);
    const levelOne = phase.rows.filter(row => row.level === 1).reduce((sum, row) => sum + Number(row.plannedHours), 0);
    expect(levelOne).toBeCloseTo(Number(phase.plannedHours), 6);
  }

  // The contract filter narrows the figures; the counts stay whole.
  const unset = await request.get(`${path}&contract=NOT_SET`);
  expect(unset.status()).toBe(200);
  const unsetReady = await unset.json() as typeof ready;
  expect(unsetReady.figures).toMatchObject({ contractType: "NOT_SET", contractCounts: ready.figures.contractCounts });
  expect(unsetReady.figures.totals.plannedWorkPackageCount).toBe(ready.figures.contractCounts.NOT_SET);

  const older = ready.baselines[1]!;
  const selected = await request.get(`${path}&baselineId=${older.id}&timeZone=Europe%2FZurich`);
  expect(selected.status()).toBe(200);
  const olderReady = await selected.json() as typeof ready;
  expect(olderReady).toMatchObject({ baseline: older, figures: { totals: { plannedHours: "321.5" } } });
  expect(olderReady.figures.phases.flatMap(phase => phase.rows))
    .not.toContainEqual(expect.objectContaining({ scopeItemId: addedPackage!.scopeItemId }));
  expect(olderReady.figures.withoutPlanned)
    .toContainEqual(expect.objectContaining({ scopeItemId: addedPackage!.scopeItemId, reason: "ADDED_AFTER_BASELINE" }));

  const empty = await request.get(`/api/projects/${withoutBaseline.id}/progress?today=2026-11-29`);
  expect(empty.status()).toBe(200);
  expect(await empty.json()).toMatchObject({ status: "NO_BASELINE", project: { id: withoutBaseline.id }, baselines: [] });
});

test("the progress endpoint rejects invalid dates, zones and repeated selectors", { tag: "@smoke" }, async ({ request }) => {
  const projects: Array<{ id: string; code: string }> = await (await request.get("/api/projects")).json();
  const { id } = projects.find(item => item.code === "DEMO-M5")!;
  for (const query of [
    "?today=2026-02-29",
    "?today=2026-11-29&timeZone=Not%2FAZone",
    "?today=2026-11-29&today=2026-11-30",
    "?today=2026-11-29&baselineId=bad",
    "?today=2026-11-29&contract=TIME_AND_MATERIAL",
    "?today=2026-11-29&contract=NOT_SET&contract=FIXED_PRICE",
  ]) {
    const invalid = await request.get(`/api/projects/${id}/progress${query}`);
    expect(invalid.status(), query).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { message: "Could not read the Progress settings in this link. Reload the page and try again." } });
  }
});
