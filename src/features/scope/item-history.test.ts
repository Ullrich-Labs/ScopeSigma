import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HistoryField, HistoryValue, ScopeItemDetail, WorkspaceHistoryRevision } from "@/contracts/scope-workspace";
import { ItemHistory } from "./item-history";

const value = (text: HistoryValue["value"]): HistoryValue => ({ present: true, value: text, preview: null, truncated: false, collectionTruncated: false });
const fields: HistoryField[] = [
  { field: "title", status: "CHANGED", previous: value("Original title"), next: value("Revised title") },
  // The DTO intentionally omits previous.value on carried-forward fields.
  { field: "expectedEffortHours", status: "UNCHANGED", previous: { present: true, truncated: false, collectionTruncated: false }, next: value("9007199254740993.123456789") },
];
const revision: WorkspaceHistoryRevision = {
  kind: "Scope", entityId: "entity-full-id", revisionId: "revision-full-id", revisionNumber: 2,
  title: "Revised title", lifecycle: "ACTIVE", actorId: "actor-full-id", actorAssurance: "LOCAL_UNVERIFIED",
  comparison: "REVISION", previousRevision: { revisionId: "previous-full-id", revisionNumber: 1, sequence: 3 },
  change: { sequence: 5, changeSetId: "changeset-full-id", code: "REVIEW", reason: "CLARIFIED_SCOPE", explanation: "Explain the intermediate edit",
    sourceType: "MANUAL", sourceReference: "Source evidence", actorName: "Local author", at: "2026-10-14T12:00:00.000Z" },
  fields, changedFields: ["title"], carriedForwardFields: ["expectedEffortHours"], incompleteFields: [], metadataTruncated: [],
};
const detail = { history: [revision], historyWindow: { limit: 50, hasMore: false, oldestSequence: 5,
  oldestKey: { sequence: 5, kind: "Scope" as const, revisionId: revision.revisionId } }, baselines: [], baselinesWindow: { limit: 50, hasMore: false } };
const render = (input: Pick<ScopeItemDetail, "history" | "historyWindow" | "baselines" | "baselinesWindow"> = detail) => renderToStaticMarkup(createElement(ItemHistory, { detail: input }));
// Inspect opening-tag semantics without depending on React's attribute order.
const tags = (html: string, tag: string) => html.match(new RegExp(`<${tag}\\b[^>]*>`, "g")) ?? [];
const hasAttribute = (tag: string, name: string, content: string) => tag.includes(`${name}="${content}"`);
const classTags = (html: string, tag: string, name: string) => tags(html, tag).filter(tag => hasAttribute(tag, "class", name));

describe("item history presentation", () => {
  it("shows semantic headings and before/after comparisons with attribution, source and selectable supporting identities", () => {
    const html = render();
    expect(html).toMatch(/<h3\b[^>]*>Revision history &amp; change context<\/h3>/);
    expect(html).toMatch(/<h4\b[^>]*>Scope change<\/h4>/);
    const technical = html.match(/<details class="history-identities">[\s\S]*?<\/details>/)?.[0];
    expect(technical).toContain("<dt>Scope revision</dt><dd>2</dd>");
    expect(html.replace(technical!, "")).not.toMatch(/Scope (?:r2|revision)/);
    expect(tags(html, "th").filter(tag => hasAttribute(tag, "scope", "col"))).toHaveLength(3);
    expect(tags(html, "th").filter(tag => hasAttribute(tag, "scope", "row"))).toHaveLength(1);
    for (const text of ["Before", "After", "Original title", "Revised title", "Changed", "Local attribution",
      "REVIEW", "Clarified scope", "Explain the intermediate edit", "Source evidence", "Local author",
      "<dt>Sequence</dt><dd>5</dd>", "Revision 1 · sequence #3"]) expect(html).toContain(text);
    for (const id of [revision.entityId, revision.revisionId, revision.previousRevision!.revisionId, revision.actorId, revision.change.changeSetId]) {
      const identity = tags(html, "dd").find(tag => hasAttribute(tag, "title", id));
      expect(identity).toBeDefined();
      expect(html).toContain(`${identity}${id}`);
    }
    const timestamps = tags(html, "time");
    expect(timestamps).toHaveLength(2);
    for (const time of timestamps) {
      expect(hasAttribute(time, "dateTime", revision.change.at)).toBe(true);
      expect(hasAttribute(time, "title", revision.change.at)).toBe(true);
    }
    expect(html).not.toContain(`>${revision.change.at}</`);
  });
  it("preserves literal user titles while rendering controlled lifecycle values in words", () => {
    const html = render({ ...detail, history: [{ ...revision, fields: [
      { field: "title", status: "CHANGED", previous: value("GROUP"), next: value("Group") },
      { field: "lifecycleState", status: "CHANGED", previous: value("ACTIVE"), next: value("RETIRED") },
    ] }] });
    expect(html).toContain('class="history-value">GROUP</div>');
    expect(html).toContain('class="history-value">Group</div>');
    expect(html).toContain('class="history-value">Active</div>');
    expect(html).toContain('class="history-value">Retired</div>');
  });
  it("keeps short scalar/metadata content out of the tab order and mounts no collapsed carried values", () => {
    const html = render();
    expect(tags(html, "div").some(tag => hasAttribute(tag, "role", "region"))).toBe(false);
    expect(tags(html, "div").some(tag => hasAttribute(tag, "tabindex", "0"))).toBe(false);
    expect(tags(html, "dd").some(tag => hasAttribute(tag, "tabindex", "0"))).toBe(false);
    expect(tags(html, "p").some(tag => hasAttribute(tag, "tabindex", "0"))).toBe(false);
    expect(tags(html, "span").some(tag => hasAttribute(tag, "tabindex", "0"))).toBe(false);
    expect(html).toMatch(/<dt\b[^>]*>Reason<\/dt><dd>Clarified scope<\/dd>/);
    const carried = classTags(html, "details", "history-carried");
    expect(carried).toHaveLength(1);
    expect(carried[0]).not.toMatch(/\bopen=/);
    expect(html).toContain("Unchanged · carried forward");
    expect(html).not.toContain("history-carried-values");
    expect(html).not.toContain("9007199254740993.123456789");
  });
  it("names focusable long/partial metadata and keeps attribution in technical details", () => {
    const html = render({ ...detail, history: [{ ...revision, metadataTruncated: ["explanation"],
      change: { ...revision.change, actorName: "Long actor ".repeat(190) } }] });
    const explanation = tags(html, "span").find(tag => hasAttribute(tag, "aria-label", "Scope change – Change Set explanation"));
    expect(explanation).toBeDefined();
    expect(hasAttribute(explanation!, "tabindex", "0")).toBe(true);
    expect(hasAttribute(explanation!, "role", "group")).toBe(true);
    const actor = tags(html, "span").find(tag => hasAttribute(tag, "aria-label", "Scope change – Actor name"));
    expect(actor).toBeDefined();
    expect(hasAttribute(actor!, "tabindex", "0")).toBe(true);
    expect(tags(html, "dd").some(tag => tag.includes("role="))).toBe(false);
    expect(tags(html, "p").some(tag => tag.includes("role="))).toBe(false);
    expect(html).not.toContain("LOCAL_" + "UNVERIFIED");
    expect(html).toContain("Local attribution");
  });
  it("distinguishes creation, no previous value, stored null and literal stored sentinel text", () => {
    const html = render({ ...detail, history: [{ ...revision, comparison: "CREATION", previousRevision: null,
      fields: [
        { field: "description", status: "ADDED", previous: { ...value(null), present: false }, next: value(null) },
        { field: "title", status: "ADDED", previous: { ...value(null), present: false }, next: value("Empty") },
      ] }] });
    for (const text of ["Created (no earlier version)", "Added"]) expect(html).toContain(text);
    expect(html).toMatch(/<em\b[^>]*class="history-sentinel"[^>]*>No previous value<\/em>/);
    expect(html).toMatch(/<em\b[^>]*class="history-sentinel"[^>]*>Empty<\/em>/);
    expect(html).toMatch(/<div\b[^>]*class="history-value"[^>]*>Empty<\/div>/);
    expect(html).not.toContain("Previous revision ID");
  });
  it("marks incomplete comparisons and partial previews, with uniquely named before/after focus targets", () => {
    const html = render({ ...detail, history: [{ ...revision, metadataTruncated: ["explanation", "sourceReference"], fields: [{
      field: "resourceAssignments", status: "INCOMPLETE", previous: { ...value([]), collectionTruncated: true },
      next: { ...value(null), truncated: true, preview: '[{"phaseId":', collectionTruncated: true },
    }, { ...fields[0]!, previous: value("x".repeat(401)) }] }] });
    expect(html).toContain("Some fields had too many entries to compare completely.");
    expect(html).toContain("Shortened preview");
    expect(html).toContain("[{&quot;phaseId&quot;:");
    expect(html).toContain("Shortened details for Change Set explanation, Source reference");
    const focusable = classTags(html, "div", "history-value").filter(tag => hasAttribute(tag, "tabindex", "0"));
    expect(focusable).toHaveLength(2);
    expect(focusable.some(tag => hasAttribute(tag, "aria-label", "Scope change – Resource assignments – after"))).toBe(true);
    expect(focusable.some(tag => hasAttribute(tag, "aria-label", "Scope change – Title – before"))).toBe(true);
    expect(focusable.some(tag => hasAttribute(tag, "role", "region"))).toBe(false);
    expect(focusable.every(tag => hasAttribute(tag, "role", "group"))).toBe(true);
  });
  it("exposes an incomplete count even when an older comparison has no mounted table", () => {
    const incomplete: WorkspaceHistoryRevision = { ...revision, revisionId: "older", fields: [{
      field: "tags", status: "INCOMPLETE", previous: { ...value([]), collectionTruncated: true }, next: value([]),
    }], incompleteFields: ["tags"], changedFields: [], carriedForwardFields: [] };
    const html = render({ ...detail, history: [{ ...revision, fields: [] }, incomplete] });
    expect(html).toMatch(/<summary\b[^>]*>Field comparison · 0 added \/ changed · <span\b[^>]*><span\b[^>]*>! <\/span>1 incomplete<\/span>/);
    expect(html).not.toContain("history-comparison");
    expect(html).not.toContain("Some fields had too many entries");
  });
  it("keeps empty revision and baseline states explicit", () => {
    const html = render({ ...detail, history: [], historyWindow: { ...detail.historyWindow, oldestSequence: null, oldestKey: null } });
    expect(html).toContain("No saved history for this item yet.");
    expect(html).toContain("This item is not in any saved baseline yet.");
    expect(html).not.toContain("Older changes are not shown here");
  });
  it("renders 50 entries / 15 fields with only the newest table mounted and both window notices", () => {
    const large = Array.from({ length: 50 }, (_, index) => ({ ...revision, revisionId: `revision-${index}`, revisionNumber: 50 - index,
      fields: Array.from({ length: 15 }, (_, field) => ({ ...fields[0]!, field: `field${field}`, next: value("x".repeat(2048)) })) }));
    const html = render({ ...detail, history: large, historyWindow: { ...detail.historyWindow, hasMore: true }, baselinesWindow: { limit: 50, hasMore: true } });
    expect(classTags(html, "article", "history-entry")).toHaveLength(50);
    expect(classTags(html, "details", "history-change").filter(tag => /\bopen=/.test(tag))).toHaveLength(50);
    expect(classTags(html, "details", "history-fields").filter(tag => /\bopen=/.test(tag))).toHaveLength(1);
    expect(classTags(html, "table", "history-comparison")).toHaveLength(1);
    expect(tags(html, "th").filter(tag => hasAttribute(tag, "scope", "row"))).toHaveLength(15);
    expect(html).toContain("Showing only the newest 50 saved changes. Older changes are not shown here.");
    expect(html).toContain("Showing only the newest 50 baselines that include this item. Older baselines are not shown here.");
  });
});

it("starts each complete change entry expanded with a timestamp, summary and bulk controls", () => {
  const html = render();
  expect(classTags(html, "details", "history-change")[0]).toContain('open=""');
  expect(html).toContain('class="history-change-summary"');
  expect(html).toContain("Scope · Title");
  expect(html).toContain(">Expand all</button>"); expect(html).toContain(">Collapse all</button>");
});


it("keeps statuses, prototype-like text and UUID-bearing titles visible while IDs stay disclosed", () => {
  const id = "01a1946e-2a40-7345-8b27-2c254dec71a8";
  const html = render({ ...detail, history: [{ ...revision, fields: [
    ...["FIXED", "WIP", "TBD", "__proto__", "constructor", "toString"].map(text => ({ field: "statusCode", status: "CHANGED" as const, previous: value(text), next: value(text) })),
    { field: "title", status: "CHANGED", previous: value(`Title ${id}`), next: value(`Description ${id}`) },
    { field: "commercialMode", status: "CHANGED", previous: value("EFFORT_DRIVEN"), next: value("FIXED") },
    { field: "revisionId", status: "CHANGED", previous: value(id), next: value(id) },
  ] }] });
  for (const text of ["FIXED", "WIP", "TBD", "__proto__", "constructor", "toString", `Title ${id}`, `Description ${id}`, "No-buffer mode", "Buffer mode (rate may be 0)"]) expect(html).toContain(`class="history-value">${text}</div>`);
  expect(html).toContain('<summary>Technical details: saved value</summary>');
});

it("describes commercial selection from historical inputs rather than the current calculator", () => {
  const html = render({ ...detail, history: [{ ...revision, fields: [{ field: "inputsJson", status: "CHANGED",
    previous: value({ workPackageType: "PLC", commercialMode: "FIXED", commercialBufferRate: "0" }),
    next: value({ directEffortHours: "10", commercialMode: "FIXED", commercialBufferRate: "0" }),
  }] }] });
  expect(html).toContain("Commercial mode: PERT effort + buffer");
  expect(html).toContain("Commercial mode: Entered effort + buffer");
  expect(html).toContain("&quot;commercialMode&quot;: &quot;FIXED&quot;");
});
