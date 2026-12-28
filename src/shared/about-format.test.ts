import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AboutDetails } from "@/contracts/about";
import { aboutFields, aboutPlainText, formatCommitTimestamp, formatMigrationTimestamp, migrationSummary, recordedValue, RELEASE_LABEL, shortRevision } from "./about-format";
import { PRODUCT_FILE_PREFIX, PRODUCT_NAME, PRODUCT_WORDMARK } from "./product-name";

describe("About deployment metadata formatting", () => {
  it("pins the chosen product name, wordmark and download prefix (#70)", () => {
    expect(PRODUCT_NAME).toBe("ScopeΣ");
    expect(PRODUCT_WORDMARK).toEqual({ lead: "Scope", accent: "Σ" });
    expect(PRODUCT_FILE_PREFIX).toBe("ScopeSigma");
  });

  it("uses the package version as the release label", () => {
    const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
    expect(RELEASE_LABEL).toBe(`v${version}`);
  });

  it("keeps absent source state explicit and shortens only a full revision", () => {
    expect(recordedValue(undefined)).toBe("UNRECORDED");
    expect(recordedValue("  ", "UNKNOWN")).toBe("UNKNOWN");
    expect(shortRevision("ebe0f21c368a13288aa3ff3d14117153d1be07b1")).toBe("ebe0f21");
    expect(shortRevision("UNRECORDED")).toBe("UNRECORDED");
    expect(shortRevision("UNKNOWN")).toBe("UNKNOWN");
  });

  it.each(["  ", "UNRECORDED"])("does not guess a missing commit timestamp: %s", value => {
    expect(formatCommitTimestamp(value)).toBe("UNRECORDED");
  });

  it.each(["2026-10-30T13:25:57+01:00", "2026-10-30T12:25:57Z", "2024-02-29T12:25:57.123Z"])("preserves recorded ISO timestamp %s", value => {
    expect(formatCommitTimestamp(value)).toBe(value);
  });

  it.each(["not a date", "2026-10-30", "2026-10-30T12:25:57", "2026-02-30T12:00:00Z", "2025-02-29T12:00:00Z",
    "2026-13-01T12:00:00Z", "2026-10-30T24:00:00Z", "2026-10-30T12:25:57+25:00"])("marks invalid commit timestamps explicitly: %s", value => {
    expect(formatCommitTimestamp(value)).toBe("INVALID");
  });

  it("formats Drizzle's epoch-millisecond timestamp without inventing a tag or application time", () => {
    expect(formatMigrationTimestamp("1793361600000")).toBe("2026-10-30T12:00:00.000Z");
    expect(formatMigrationTimestamp("0")).toBe("1970-01-01T00:00:00.000Z");
    for (const value of [undefined, null, "", "bad", "1.5", "999999999999999999999"]) {
      expect(formatMigrationTimestamp(value)).toBe("UNKNOWN");
    }
    expect(migrationSummary({ status: "available", appliedCount: 12, latestId: 14, latestCreatedAt: "2026-10-30T12:00:00.000Z" }))
      .toBe("12 applied; latest record #14; created_at 2026-10-30T12:00:00.000Z");
    expect(migrationSummary({ status: "available", appliedCount: 0, latestId: null, latestCreatedAt: "UNKNOWN" })).toBe("0 applied; no latest migration");
    expect(migrationSummary({ status: "unavailable", appliedCount: null, latestId: null, latestCreatedAt: "UNKNOWN" })).toBe("UNAVAILABLE");
  });

  it("copies the same labelled fields displayed in the dialog as plain text", () => {
    const details: AboutDetails = { releaseLabel: RELEASE_LABEL, sourceRevision: "UNRECORDED", sourceRevisionShort: "UNRECORDED",
      sourceDirty: "UNKNOWN", sourceCommittedAt: "INVALID", serverStartedAt: "2026-10-30T12:00:00Z",
      migration: { status: "unavailable", appliedCount: null, latestId: null, latestCreatedAt: "UNKNOWN" }, nodeVersion: "v24.13.0", nextVersion: "16.4.1" };
    const text = aboutPlainText(details);
    expect(text.split("\n")).toHaveLength(10);
    expect(text.split("\n")[0]).toBe("About ScopeΣ");
    for (const { label, value } of aboutFields(details)) expect(text).toContain(`${label}: ${value}`);
    expect(text).toContain("Latest applied database migration: UNAVAILABLE");
    expect(text).not.toContain("<");
  });
});
