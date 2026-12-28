import { expect, it, vi } from "vitest";
import { CalculatorCatalogueQueries } from "@/application/calculator-catalogue-queries";
import type { ScopeSigmaDatabase } from "@/db/client";
import { managedModels } from "@/domain/calculators/registry";

function queryRows(rows: readonly unknown[]) {
  const query = {
    from: () => query, innerJoin: () => query, leftJoin: () => query,
    where: () => query, orderBy: () => query, groupBy: () => query,
    then: (resolve: (value: readonly unknown[]) => unknown) => Promise.resolve(rows).then(resolve),
  };
  return query;
}

it("orders the union of stored pins and maintained lookup declarations by ascending version ID", async () => {
  const first = "01900000-0000-7000-8000-000000000001";
  const middle = "01900000-0000-7000-8000-000000000002";
  const last = "01900000-0000-7000-8000-000000000003";
  const modelId = "legacy-version";
  const select = vi.fn()
    .mockReturnValueOnce(queryRows([{ id: "project", changeSequence: 0 }]))
    .mockReturnValueOnce(queryRows([{ model: { ...managedModels.legacy_psp, id: modelId },
      family: { key: "legacy_psp", name: "Legacy PSP" }, author: null }]))
    .mockReturnValueOnce(queryRows([
      { version: { id: first, version: "260722-v1", status: "RETIRED" }, set: { key: "base-hours" } },
      { version: { id: middle, version: "260722-v1", status: "RETIRED" }, set: { key: "planning-hours" } },
    ]))
    .mockReturnValue(queryRows([]));
  // The distinct query can return historical pins in any order. One is also declared by the implementation.
  const selectDistinct = () => queryRows([{ modelId, lookupId: last }, { modelId, lookupId: first }]);
  const database = { transaction: (read: (tx: { select: typeof select; selectDistinct: typeof selectDistinct }) => unknown) =>
    read({ select, selectDistinct }) } as unknown as ScopeSigmaDatabase;

  const catalogue = await new CalculatorCatalogueQueries(database).snapshot("project");

  expect(catalogue.models[0]?.lookupSetVersionIds).toEqual([first, middle, last]);
});
