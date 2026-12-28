import { expect, it } from "vitest";
import type { EditingScopeValues } from "@/contracts/editing";
import { changedFields } from "./api";
import { reapplyScopeProposal } from "./phase-reapply";
import { preserveStoredTitle } from "./title-drafts";

it.each([
  { name: "short CRLF", title: "Short\r\ntitle" },
  { name: "long CRLF", title: "Long\r\ntitle".repeat(80) },
  { name: "lone CR", title: "Lone\rreturn" },
])("preserves stored line endings after typing and undo: $name", ({ title }) => {
  const visible = title.replace(/\r\n?/g, "\n");
  expect(preserveStoredTitle(`${visible}x`, title)).toBe(`${visible}x`);
  const original = { title, statusCode: null } as EditingScopeValues;
  const proposed = { ...original, title: preserveStoredTitle(visible, title), statusCode: "Reviewed" };
  expect(proposed.title).toBe(title);
  expect(changedFields(original, proposed)).toEqual({ statusCode: "Reviewed" });
  const concurrent = { ...original, title: "Concurrent\r\ntitle", description: "Another edit" };
  expect(reapplyScopeProposal(original, proposed, concurrent, [])).toEqual({ ...concurrent, statusCode: "Reviewed" });
  expect(original.title).toBe(title);
});

it("keeps changed titles and new titles verbatim", () => {
  expect(preserveStoredTitle("Shortened\ntitle", "Long\r\ntitle".repeat(80))).toBe("Shortened\ntitle");
  expect(preserveStoredTitle("New\ntitle")).toBe("New\ntitle");
});
