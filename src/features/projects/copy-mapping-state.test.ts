import { describe, expect, it } from "vitest";
import { mappingState } from "./copy-mapping-state";

describe("copy mapping state (D-208)", () => {
  const unmatched = "Name used by a retired or similar entry · choose a target or drop it";
  const source = { id: "s", name: "Commissioning" };
  it("tells the user an unmatched department is added to the target", () => {
    expect(mappingState({ source, outcome: "added" }, [{ id: "t", name: "Engineering" }], unmatched)).toBe("No match yet · will be added to the target project (or choose a match or drop it)");
  });
  it("keeps the clash text for a department that cannot be added", () => {
    expect(mappingState({ source, outcome: "unmatched" }, [], unmatched)).toBe(unmatched);
  });
  it("shows automatic and ambiguous matches as before", () => {
    expect(mappingState({ source, outcome: "matched", targetId: "t" }, [{ id: "t", name: "commissioning" }], unmatched)).toBe("Match automatically to commissioning");
    expect(mappingState({ source, outcome: "ambiguous" }, [{ id: "a", name: "Commissioning" }, { id: "b", name: "COMMISSIONING" }], unmatched)).toBe("Multiple matches · choose a target");
  });
});
