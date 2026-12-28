import { describe, expect, it } from "vitest";
import { readEventsCursor, readHistoryRequest } from "./project-history-http";

const url = (query: string) => `http://127.0.0.1/api/projects/x/history${query}`;

describe("Project history request validation (#760)", () => {
  it("returns typed filters and the cursor", () => {
    const person = "0190f5a4-0000-7000-8000-000000000001";
    expect(readHistoryRequest(url(`?person=${person}&from=2026-11-01T00:00:00.000Z&to=2026-11-02T00:00:00.000Z&kind=items&kind=items&kind=sharing&cursor=abc`)))
      .toEqual({ filters: { personId: person, from: "2026-11-01T00:00:00.000Z", to: "2026-11-02T00:00:00.000Z", kinds: ["items", "sharing"] }, cursor: "abc" });
    expect(readHistoryRequest(url(""))).toEqual({ filters: {}, cursor: null });
  });

  it("refuses unknown kinds, bad people, bad instants, inverted ranges and repeated values", () => {
    for (const query of ["?kind=widgets", "?person=bob", "?from=yesterday", "?from=2026-11-02T00:00:00Z&to=2026-11-01T00:00:00Z",
      "?person=0190f5a4-0000-7000-8000-000000000001&person=0190f5a4-0000-7000-8000-000000000002", `?cursor=${"x".repeat(401)}`]) {
      expect(() => readHistoryRequest(url(query)), query).toThrow();
    }
    expect(() => readEventsCursor(url("?cursor=a&cursor=b"))).toThrow();
    expect(readEventsCursor(url(""))).toBeNull();
  });
});
