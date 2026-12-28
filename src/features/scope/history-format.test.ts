import { describe, expect, it } from "vitest";
import type { HistoryValue, ScopeItemDetail } from "@/contracts/scope-workspace";
import { baselinesWindowNotice, formatHistoryTimestamp, formatHistoryValue, historyFieldLabel, historyStatuses, historyTextNeedsFocus, historyWindowNotice } from "./history-format";

const stored = (value: HistoryValue["value"]): HistoryValue => ({ present: true, value, preview: null, truncated: false, collectionTruncated: false });

describe("history presentation without value coercion", () => {
  it("distinguishes an absent predecessor, stored null and empty text", () => {
    expect(formatHistoryValue({ ...stored(null), present: false }).text).toBe("No previous value");
    expect(formatHistoryValue(stored(null)).text).toBe("Empty");
    expect(formatHistoryValue(stored("")).text).toBe("Empty text");
  });
  it.each(["0.000000", "9007199254740993.123456789", false, 0])("preserves scalar %s verbatim", value => {
    expect(formatHistoryValue(stored(value))).toEqual({ text: String(value), kind: "stored", notices: [] });
  });
  it("indents nested collections without rounding their decimal strings", () => {
    const value = [{ phaseRevisionId: "exact-phase", assignmentUnits: "2.000000", hours: "9007199254740993.123456789" }];
    expect(formatHistoryValue(stored(value)).text).toBe(`[
  {
    "phaseRevisionId": "exact-phase",
    "assignmentUnits": "2.000000",
    "hours": "9007199254740993.123456789"
  }
]`);
    expect(formatHistoryValue(stored({ inputs: { enabled: false, unset: null } })).text).toBe(`{
  "inputs": {
    "enabled": false,
    "unset": null
  }
}`);
  });
  it("renders malformed truncated JSON literally with a partial-preview notice", () => {
    const preview = '[{"units":"0.200000';
    expect(formatHistoryValue({ ...stored(null), preview, truncated: true })).toEqual({ text: preview, kind: "stored",
      notices: ["Shortened preview: the full text is not shown here."] });
    expect(formatHistoryValue({ ...stored(null), truncated: true }).text).toBe("Preview unavailable");
  });
  it("distinguishes stored text from sentinels", () => {
    for (const text of ["No previous value", "Empty", "Empty text", "Preview unavailable", "Value not included"]) {
      expect(formatHistoryValue(stored(text))).toMatchObject({ text, kind: "stored" });
    }
  });
  it("classifies every sentinel and labels whitespace-only strings", () => {
    const sentinels = [{ ...stored(null), present: false }, stored(null), stored(""),
      { ...stored(null), truncated: true }, { present: true, truncated: false, collectionTruncated: false }, stored(" \t\n ")];
    for (const sentinel of sentinels) expect(formatHistoryValue(sentinel).kind).toBe("sentinel");
    expect(formatHistoryValue(stored(" \t\n ")).text).toBe("Whitespace only (4 characters)");
    expect(formatHistoryValue(stored(" ")).text).toBe("Whitespace only (1 character)");
    expect(formatHistoryValue(stored(" text "))).toMatchObject({ text: " text ", kind: "stored" });
  });
  it("labels collection bounds independently of payload clipping", () => {
    const partial = { ...stored([]), collectionTruncated: true };
    expect(formatHistoryValue(partial).notices).toEqual(["Partial list: too many entries to compare them all."]);
    expect(formatHistoryValue({ ...partial, truncated: true, preview: "[" }).notices).toHaveLength(2);
  });
  it("provides human field labels and both text and glyph cues for every status", () => {
    expect(historyFieldLabel("actualEffortHours")).toBe("Actual effort (h)");
    expect(historyFieldLabel("parentScopeItemId")).toBe("Parent item ID");
    expect(historyFieldLabel("resourceAssignments")).toBe("Resource assignments");
    expect(historyFieldLabel("lookupVersionIds")).toBe("Lookup version IDs");
    expect(historyFieldLabel("futureFieldName")).toBe("Future Field Name");
    for (const [status, badge] of Object.entries(historyStatuses)) {
      expect(badge.label.toUpperCase()).toContain(status);
      expect(badge.glyph).toBeTruthy();
    }
  });
});

describe("history focus cues and localized timestamps", () => {
  it("focuses only partial, long or sufficiently multiline text", () => {
    expect(historyTextNeedsFocus("Short scalar")).toBe(false);
    expect(historyTextNeedsFocus("x".repeat(400))).toBe(false);
    expect(historyTextNeedsFocus("x".repeat(401))).toBe(true);
    expect(historyTextNeedsFocus("Short partial", true)).toBe(true);
    expect(historyTextNeedsFocus("x\n".repeat(8))).toBe(true);
  });
  it("formats a medium localized date/time with a short zone without invalid Intl options", () => {
    const at = "2026-10-14T12:00:00.000Z";
    const utc = formatHistoryTimestamp(at, "en-US", "UTC");
    expect(utc).toContain("Oct 14, 2026");
    expect(utc).toMatch(/12:00:00\s?PM UTC$/);
    const berlin = formatHistoryTimestamp(at, "en-GB", "Europe/Berlin");
    expect(berlin).toContain("14 Oct 2026");
    expect(berlin).toContain("14:00:00");
    expect(berlin).toMatch(/(?:CEST|GMT\+2)$/);
  });
});

describe("bounded history notices", () => {
  const window: ScopeItemDetail["historyWindow"] = { limit: 50, hasMore: true, oldestSequence: 999,
    oldestKey: { sequence: 17, kind: "Scope", revisionId: "exact-revision" } };
  it("states that older rows are hidden without exposing their sequence", () => {
    expect(historyWindowNotice(window)).toBe("Showing only the newest 50 saved changes. Older changes are not shown here.");
    expect(historyWindowNotice({ ...window, oldestKey: { ...window.oldestKey!, sequence: 0 } })).not.toContain("sequence");
    expect(historyWindowNotice({ ...window, oldestKey: null })).not.toContain("sequence");
  });
  it("only shows limits for overflow, for history and baseline membership separately", () => {
    expect(historyWindowNotice({ ...window, hasMore: false })).toBeNull();
    expect(baselinesWindowNotice({ limit: 50, hasMore: false })).toBeNull();
    expect(baselinesWindowNotice({ limit: 25, hasMore: true })).toBe("Showing only the newest 25 baselines that include this item. Older baselines are not shown here.");
  });
});
