import { describe, expect, it } from "vitest";
import { backupFilenameOptions, buildBackupFilename } from "./backup-filename";

const id = "019cefc2-2280-7000-8000-1234abcdef12";
const filename = (at: string, env: Record<string, string | undefined> = {}) => buildBackupFilename(at, id, backupFilenameOptions(env));
describe("D-088 downloaded backup filename", () => {
  it("defaults to UTC, preserves minute precision and derives the unique suffix from UUIDv7", () => {
    expect(filename("2026-10-30T09:05:59.999Z")).toBe("ScopeSigma-2026-10-30-0905-abcdef12.tar.gz");
    expect(filename("2026-10-30T00:00:00Z")).toContain("-0000-");
    expect(buildBackupFilename("2026-10-30T09:05:00Z", id.replace("abcdef12", "abcdef13"), { timeZone: "UTC" })).toContain("-abcdef13.tar.gz");
  });
  it("uses the configured label and IANA zone across date and year boundaries", () => {
    expect(filename("2026-12-31T23:30:00Z", { SCOPESIGMA_BACKUP_LABEL: "Site-1", SCOPESIGMA_TIME_ZONE: "Europe/Berlin" })).toBe("ScopeSigma-Site-1-2027-01-01-0030-abcdef12.tar.gz");
    expect(filename("2026-01-01T00:30:00Z", { SCOPESIGMA_TIME_ZONE: "America/New_York" })).toBe("ScopeSigma-2025-12-31-1930-abcdef12.tar.gz");
  });
  it("uses daylight-saving time from the configured zone, retaining unique suffixes in repeated minutes", () => {
    const env = { SCOPESIGMA_TIME_ZONE: "Europe/Berlin" };
    expect(filename("2026-07-01T10:05:00Z", env)).toContain("-1205-");
    expect(filename("2026-10-25T00:30:00Z", env)).toBe(filename("2026-10-25T01:30:00Z", env));
    expect(filename("2026-10-25T01:30:00Z", env)).not.toContain(":");
  });
  it.each(["", "a".repeat(33), "../test"])("rejects invalid labels without silently mangling %s", label => {
    expect(() => backupFilenameOptions({ SCOPESIGMA_BACKUP_LABEL: label })).toThrow("SCOPESIGMA_BACKUP_LABEL");
  });
  it("accepts the maximum label length", () => {
    expect(filename("2026-10-30T09:05:00Z", { SCOPESIGMA_BACKUP_LABEL: "a".repeat(32) })).toContain("a".repeat(32));
  });
  it.each(["", "Europe/Nowhere", "+01:00"])("rejects invalid zones %s", timeZone => {
    expect(() => backupFilenameOptions({ SCOPESIGMA_TIME_ZONE: timeZone })).toThrow("SCOPESIGMA_TIME_ZONE");
  });
  it("requires the full UUIDv7 identity from the verified dump name", () => {
    expect(() => buildBackupFilename("2026-10-30T09:05:00Z", "abcdef12", { timeZone: "UTC" })).toThrow("UUIDv7");
  });
});
