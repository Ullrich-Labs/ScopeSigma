import { describe, expect, it } from "vitest";
import { resolveVocabularyAsOf } from "./vocabulary";
import { vocabularyComparisonLabel, vocabularyChoiceLabel } from "@/shared/plain-language";
const originals = [{ id: "t", label: "Original", createdSequence: 2 }];
const revisions = [{ id: "retired", entryId: "t", changeSequence: 6, label: "New name", lifecycleState: "RETIRED" as const },
  { id: "renamed", entryId: "t", changeSequence: 4, label: "New name", lifecycleState: "ACTIVE" as const }];
describe("sequence-pinned vocabulary", () => {
  it("omits definitions created after the requested sequence", () => expect(resolveVocabularyAsOf(originals, revisions, 1).size).toBe(0));
  it("uses originals until the first rename, without changing its inputs", () => {
    expect(resolveVocabularyAsOf(originals, revisions, 3).get("t")).toEqual({ id: "t", label: "Original", lifecycleState: "ACTIVE", revisionId: null });
    expect(originals[0]!.label).toBe("Original");
  });
  it("selects the greatest sequence, independently of input order and inclusive of the pin", () => {
    expect(resolveVocabularyAsOf(originals, revisions, 4).get("t")).toMatchObject({ label: "New name", revisionId: "renamed", lifecycleState: "ACTIVE" });
    expect(resolveVocabularyAsOf(originals, [...revisions].reverse(), 7).get("t")).toMatchObject({ revisionId: "retired", lifecycleState: "RETIRED" });
  });
  it("keeps immutable originals when the creation sequence is unavailable", () => expect(resolveVocabularyAsOf([{ id: "old", label: "Old" }], [], 0).get("old")?.label).toBe("Old"));
  it("uses neutral side labels in either comparison direction", () => {
    expect(vocabularyComparisonLabel("Robot", "Robotics", "First")).toBe('Robotics (called "Robot" in First)');
    expect(vocabularyComparisonLabel("Robotics", "Robot", "Newer")).toBe('Robot (called "Robotics" in Newer)');
    expect(vocabularyComparisonLabel("Robot", null, "First")).toBe("Robot");
    expect(vocabularyComparisonLabel("Robot", "Robot", "First")).toBe("Robot");
    expect(vocabularyChoiceLabel("Robot", "RETIRED")).toBe("Robot · Retired");
  });
});
