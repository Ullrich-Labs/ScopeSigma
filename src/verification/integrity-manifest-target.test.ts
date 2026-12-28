import { describe, expect, it } from "vitest";
import { assertIntegrityManifestTarget } from "./integrity-manifest-target";

describe("Integrity manifest scratch guard", () => {
  const scratchName = `scopesigma_integrity_manifest_${"a".repeat(32)}`;
  const url = `postgresql://admin:secret@postgres:5432/${scratchName}`;
  it("accepts exactly this invocation's scratch database", () => {
    expect(assertIntegrityManifestTarget(url, scratchName)).toBe(scratchName);
  });
  it.each(["scopesigma", "postgres", "scopesigma_restore_test", "scopesigma_integrity_manifest", `scopesigma_integrity_manifest_${"b".repeat(32)}`])("refuses migration and cleanup of %s", name => {
    expect(() => assertIntegrityManifestTarget(url.replace(scratchName, name), scratchName)).toThrow("own scratch database");
  });
  it("refuses forged scratch names and database/host overrides", () => {
    for (const name of ["scopesigma", `${scratchName}\n`, `${scratchName}\"; DROP DATABASE scopesigma;--`]) {
      expect(() => assertIntegrityManifestTarget(`postgresql://admin:secret@postgres/${name}`, name)).toThrow();
    }
    for (const suffix of ["?dbname=scopesigma", "?host=live", "#ignored"]) {
      expect(() => assertIntegrityManifestTarget(`${url}${suffix}`, scratchName)).toThrow("own scratch database");
    }
  });
});
