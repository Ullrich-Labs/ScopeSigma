import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  auditChangedFields, auditDetailIsName, auditEventDetail, auditEventKind, auditEventLabel, auditEventTypes, eventTypesForKinds, historyKinds,
  summarizeEventCounts,
} from "./project-history-events";

const eventName = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** Audit event type literals written or compared in one source file (AST plus SQL text). */
function auditEventTypeLiterals(source: string, fileName = "source.ts"): string[] {
  const found = new Set<string>();
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const named = (node: ts.Node | undefined, name: string) => !!node && (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && node.text === name;
  const isEventTypeTarget = (node: ts.Node): boolean => {
    let value: ts.Node = node;
    while (ts.isConditionalExpression(value.parent) || ts.isParenthesizedExpression(value.parent) || ts.isAsExpression(value.parent)
      || ts.isSatisfiesExpression(value.parent)) {
      if (ts.isConditionalExpression(value.parent) && value.parent.condition === value) return false;
      value = value.parent;
    }
    const parent = value.parent;
    if (ts.isPropertyAssignment(parent) && parent.initializer === value) return named(parent.name, "eventType");
    if (ts.isVariableDeclaration(parent) && parent.initializer === value) return named(parent.name, "eventType");
    if (ts.isBinaryExpression(parent) && parent.right === value) {
      const left = parent.left;
      const leftName = ts.isPropertyAccessExpression(left) ? left.name : left;
      return named(leftName, "eventType") || named(leftName, "event_type");
    }
    if (ts.isCallExpression(parent)) {
      const callee = parent.expression;
      // Local audit row helpers: audit("SCOPE_ITEM_RETIRED", ...).
      if (named(callee, "audit") && parent.arguments[0] === value) return true;
      // Drizzle comparisons: eq(auditEvents.eventType, "PROJECT_REFRESHED").
      const first = parent.arguments[0];
      return !!first && first !== value && ts.isPropertyAccessExpression(first) && named(first.name, "eventType");
    }
    return false;
  };
  const visit = (node: ts.Node) => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && eventName.test(node.text) && isEventTypeTarget(node)) found.add(node.text);
    if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const text = node.getText(file);
      for (const match of text.matchAll(/(?:event_type|eventType\})\s*(?:=|<>|!=)\s*'([A-Z][A-Z0-9_]+)'/g)) found.add(match[1]!);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...found].sort();
}

describe("Project history labels (#760)", () => {
  it("labels every audit event type written or compared anywhere in src/", () => {
    const root = resolve(process.cwd(), "src");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" })
      .map(file => file.replaceAll("\\", "/"))
      .filter(file => /\.tsx?$/.test(file) && !/\.(?:test|spec)\.tsx?$/.test(file) && !file.endsWith("project-history-events.ts"));
    expect(files.length).toBeGreaterThan(100);
    const found = new Map<string, string[]>();
    for (const file of files) {
      for (const type of auditEventTypeLiterals(readFileSync(join(root, file), "utf8"), file)) found.set(type, [...found.get(type) ?? [], file]);
    }
    // Sanity: the scan sees the writers named in the ticket, including indirect ones.
    for (const type of ["SCOPE_ITEM_RETIRED", "ESTIMATE_RETIRED", "VOCABULARY_RETIRED", "VOCABULARY_RENAMED", "TAG_CREATED", "SCOPE_COPIED", "LEGACY_IMPORT_COMMITTED"]) {
      expect(found.has(type), type).toBe(true);
    }
    const unlabelled = [...found].filter(([type]) => !Object.hasOwn(auditEventTypes, type)).map(([type, where]) => `${type} (${where.join(", ")})`);
    expect(unlabelled, "Add a plain-language label in src/shared/project-history-events.ts").toEqual([]);
  });

  it("detects a new event type in each writing style", () => {
    const source = `
      insert({ eventType: "WIDGET_ADDED" });
      const row = { eventType: flag === "x" ? "WIDGET_MOVED" : "WIDGET_DROPPED" };
      let eventType: string; eventType = "WIDGET_SWAPPED";
      audit("WIDGET_RESET", "WIDGET", id);
      where(eq(auditEvents.eventType, "WIDGET_FOUND"));
      sql\`select 1 from audit_events a where a.event_type = 'WIDGET_SQL' and \${auditEvents.eventType} = 'WIDGET_TPL'\`;
      const notAnEvent = { subjectType: "SCOPE_ITEM", status: "COMMITTED_STATE" };`;
    expect(auditEventTypeLiterals(source)).toEqual(["WIDGET_ADDED", "WIDGET_DROPPED", "WIDGET_FOUND", "WIDGET_MOVED", "WIDGET_RESET", "WIDGET_SQL", "WIDGET_SWAPPED", "WIDGET_TPL"]);
  });

  it("shows an unknown type by its stored name instead of hiding it", () => {
    expect(auditEventLabel("SCOPE_ITEM_REVISED")).toBe("Item revised");
    expect(auditEventLabel("FUTURE_THING_HAPPENED")).toBe("FUTURE_THING_HAPPENED");
    expect(auditEventKind("FUTURE_THING_HAPPENED")).toBeNull();
    expect(summarizeEventCounts({ FUTURE_THING_HAPPENED: 2, SCOPE_ITEM_CREATED: 1 })).toBe("1 item created, 2 × FUTURE_THING_HAPPENED");
  });

  it("builds the Change Set summary in a fixed order with singular and plural words", () => {
    expect(summarizeEventCounts({ PHASE_REVISED: 1, ESTIMATE_CREATED: 1, SCOPE_ITEM_REVISED: 3, CHANGE_SET_CREATED: 1 }))
      .toBe("3 items revised, 1 estimate created, 1 phase revised");
    expect(summarizeEventCounts({ CHANGE_SET_CREATED: 1 })).toBe("No changes are saved in this Change Set yet.");
    expect(summarizeEventCounts({ TAG_CREATED: 2, DIMENSION_VALUE_CREATED: 1, VOCABULARY_RENAMED: 1 }))
      .toBe("2 tags created, 1 dimension value created, 1 vocabulary entry renamed");
  });

  it("maps kinds to event types; bookkeeping events match no kind", () => {
    expect(eventTypesForKinds(["phases"])).toEqual(["PHASE_CREATED", "PHASE_REVISED", "PHASE_RETIRED"]);
    expect(eventTypesForKinds(["baselines", "sharing"])).toEqual([]);
    expect(eventTypesForKinds([...historyKinds])).not.toContain("CHANGE_SET_CREATED");
    for (const type of Object.keys(auditEventTypes)) expect(auditEventLabel(type)).not.toMatch(/_/);
  });

  it("reads only named display fields from audit summaries", () => {
    expect(auditEventDetail("VOCABULARY_RENAMED", { oldValue: "PLC", newValue: "Controls" })).toBe("PLC → Controls");
    expect(auditEventDetail("VOCABULARY_RETIRED", { kind: "TAG", id: "x", oldValue: "Hydraulics", newValue: "Hydraulics" })).toBe("Hydraulics");
    expect(auditEventDetail("PROJECT_VISIBILITY_CHANGED", { from: false, to: true })).toBe("Hidden from the project list");
    // A week closed by hand is its own History entry, told apart from an imported week (D-223, #1042).
    expect(auditEventLabel("WEEKLY_HOURS_WEEK_CLOSED")).toBe("Week closed with hours entered by hand");
    expect(auditEventDetail("WEEKLY_HOURS_WEEK_CLOSED", { week: "2026-W49", source: "MANUAL" })).toBe("Closes week 2026-W49 with the hours entered by hand, no Jira file");
    expect(auditEventDetail("WEEKLY_HOURS_IMPORT_CONFIRMED", { week: "2026-W49" })).toBe("Covers week 2026-W49 (Jira import)");
    expect(auditEventDetail("PROJECT_TEMPLATE_CHANGED", { from: true, to: false })).toBe("Removed from templates");
    expect(auditEventDetail("PROJECT_STAFFING_SETTING_CHANGED", { from: "7.1", to: "7.5" })).toBe("Productive hours per FTE day: 7.1 h → 7.5 h");
    expect(auditEventDetail("SCOPE_ITEM_RETIRED", { retiredReason: "SCOPE_REMOVED" })).toBe("Reason: Scope removed");
    expect(auditEventDetail("SCOPE_COPIED", { itemCount: 1, estimateCount: 3, sourceProjectId: "x" })).toBe("1 item, 3 estimates");
    expect(auditEventDetail("PHASE_CREATED", { name: "Design", phaseCode: "P1" })).toBe("P1 · Design");
    // #786: names identify the subject; descriptions of a project-level change belong in Details.
    expect(["PHASE_CREATED", "PROJECT_CREATED", "TAG_CREATED", "VOCABULARY_RENAMED"].every(auditDetailIsName)).toBe(true);
    expect(["PROJECT_VISIBILITY_CHANGED", "PROJECT_TEMPLATE_CHANGED", "PROJECT_IMPORTED", "SCOPE_COPIED", "SCOPE_ITEM_RETIRED"].some(auditDetailIsName)).toBe(false);
    expect(auditEventDetail("PROJECT_REFRESHED", { source: { nested: true } })).toBeNull();
    expect(auditEventDetail("UNKNOWN", { name: "x" })).toBeNull();
    expect(auditChangedFields({ changedFields: ["title", 3, "sortOrder"] })).toEqual(["title", "sortOrder"]);
    expect(auditChangedFields({})).toEqual([]);
  });
});
