import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { historyField, scopeHistory, type HistoryFieldRow } from "@/application/scope-history-queries";
import { HISTORY_LIMITS } from "@/contracts/scope-workspace";
import type { ScopeSigmaDatabase } from "@/db/client";

const row: HistoryFieldRow = { field: "description", changed: true, previousPresent: true,
  previousText: '"Before"', nextText: '"After"', previousTruncated: false, nextTruncated: false,
  previousCollectionTruncated: false, nextCollectionTruncated: false };

const raw = { kind: "Scope", entity_id: "item", id: "revision", revision_number: 2, project_sequence: "7",
  title: "Title", lifecycle: "ACTIVE", change_set_id: "change", created_by: "actor", actor_assurance: "LOCAL_UNVERIFIED",
  created_at: "2026-10-14 14:13:12.123456+02", previous_id: "previous", previous_number: 1, previous_sequence: "5",
  code: null, reason: "OTHER", explanation: "Reason", source_type: "SYSTEM", source_reference: null, actor_name: "Local",
  fields: [], metadata_truncated: [] };

describe("bounded immutable revision values", () => {
  it("normalizes raw timestamp strings and bigint sequences to the existing DTO", async () => {
    const execute = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({ rows: [raw] });
    const transaction = vi.fn().mockImplementation(async callback => callback({ execute }));
    const database = { transaction } as unknown as ScopeSigmaDatabase;
    const { history } = await scopeHistory(database, "project", "item", 7);
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { accessMode: "read only" });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(new PgDialect().sqlToQuery(execute.mock.calls[0]![0])).toMatchObject({
      sql: "set local statement_timeout = 5000", params: [] });
    expect(history[0]).toMatchObject({ revisionNumber: 2,
      change: { sequence: 7, at: "2026-10-14T12:13:12.123Z" },
      previousRevision: { revisionId: "previous", revisionNumber: 1, sequence: 5 } });
  });
  it.each([50, 51])("reports the last returned full order key for %i tied rows, excluding the overflow probe", async count => {
    const rows = Array.from({ length: count }, (_, index) => ({ ...raw,
      kind: index < HISTORY_LIMITS.revisions - 1 ? "Estimate" : "Scope",
      id: `revision-${String(count - index).padStart(3, "0")}` }));
    const execute = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({ rows });
    const database = { transaction: vi.fn().mockImplementation(async callback => callback({ execute })) } as unknown as ScopeSigmaDatabase;
    const result = await scopeHistory(database, "project", "item", 7);
    expect(result.history).toHaveLength(HISTORY_LIMITS.revisions);
    expect(result.historyWindow).toEqual({ limit: HISTORY_LIMITS.revisions, hasMore: count > HISTORY_LIMITS.revisions,
      oldestSequence: 7, oldestKey: { sequence: 7, kind: "Scope", revisionId: rows[HISTORY_LIMITS.revisions - 1]!.id } });
  });
  it("distinguishes creation from changing a stored value to null", () => {
    const creation = historyField({ ...row, previousPresent: false, previousText: null, nextText: "null" });
    expect(creation.status).toBe("ADDED");
    expect(creation.previous).toMatchObject({ present: false, value: null });
    expect(creation.next).toMatchObject({ present: true, value: null });
    expect(historyField({ ...row, nextText: "null" })).toMatchObject({ status: "CHANGED", next: { present: true, value: null } });
  });
  it("oversized collections remain incomplete", () => {
    for (const previousCollectionTruncated of [false, true]) {
      const field = historyField({ ...row, changed: false, nextText: "[]", previousText: "[]",
        previousCollectionTruncated, nextCollectionTruncated: !previousCollectionTruncated });
      expect(field.status).toBe("INCOMPLETE");
      expect(field.previous).toHaveProperty("value");
      expect(field.previous).toHaveProperty("preview");
    }
  });
  it("unchanged values serialize only once, including nulls and truncated previews", () => {
    for (const text of ['"Before"', "null", '"' + "x".repeat(HISTORY_LIMITS.valueCharacters - 1)]) {
      const truncated = text.length === HISTORY_LIMITS.valueCharacters;
      const field = historyField({ ...row, changed: false, previousText: text, nextText: text,
        previousTruncated: truncated, nextTruncated: truncated });
      expect(field.status).toBe("UNCHANGED");
      expect(field.previous).toEqual({ present: true, truncated, collectionTruncated: false });
      const serialized = JSON.parse(JSON.stringify(field));
      expect(serialized.previous).not.toHaveProperty("value");
      expect(serialized.previous).not.toHaveProperty("preview");
      expect(field.next).toMatchObject(truncated ? { value: null, preview: text, truncated: true }
        : { value: JSON.parse(text), preview: null, truncated: false });
    }
  });
});
