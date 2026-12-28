import { expect, it } from "vitest";
import { recoveryManifestSchema, fingerprint, storedRecoveryFacts } from "../../scripts/ops/recovery-manifest";
const legacy = { schemaSha256: "a".repeat(64), tables: [], sequences: [], migrations: [], baselines: [], reports: [] };
it("parses historical exclusions as empty without changing legacy checksum", () => {
  const parsed = recoveryManifestSchema.parse(legacy);
  expect(parsed.excludedTableData).toEqual([]);
  expect(fingerprint(parsed)).toBe(fingerprint(legacy));
});
it("refuses exclusion of any project or other table", () => {
  for (const excludedTableData of [["public.projects"], ["diagnostic_events"], ["public.diagnostic_events", "public.projects"]]) {
    expect(() => recoveryManifestSchema.parse({ ...legacy, excludedTableData })).toThrow();
  }
});
it("binds the approved exclusion into the stored-facts fingerprint", () => {
  const parsed = recoveryManifestSchema.parse({ ...legacy, excludedTableData: ["public.diagnostic_events"] });
  expect(fingerprint(storedRecoveryFacts(parsed))).not.toBe(fingerprint(storedRecoveryFacts(legacy)));
});
