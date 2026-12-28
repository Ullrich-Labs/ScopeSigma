import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as enumerations from "./enumerations";
import {
  actorAssuranceEnum, changeReasonCodeEnum, changeSourceTypeEnum, componentSourceKindEnum,
  contractTypeEnum, lifecycleStateEnum, metricCategoryEnum, retiredReasonEnum, scopeNodeTypeEnum,
} from "@/db/schema";

const root = resolve(import.meta.dirname, "..");
const home = "shared/enumerations.ts";
const lists = Object.entries<unknown>(enumerations).filter((entry): entry is [string, readonly string[]] =>
  Array.isArray(entry[1]) && entry[1].every(value => typeof value === "string"));

/** Every string-literal list or union that names all values of an enumeration is a copy. */
function copies(file: string, source: string): string[] {
  const found: string[] = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const check = (node: ts.Node, values: string[]) => {
    for (const [name, list] of lists) {
      if (list.length > 1 && list.every(value => values.includes(value))) {
        found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} copies ${name}`);
      }
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isArrayLiteralExpression(node)) check(node, node.elements.filter(ts.isStringLiteralLike).map(element => element.text));
    if (ts.isUnionTypeNode(node)) {
      check(node, node.types.flatMap(type => ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal) ? [type.literal.text] : []));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

describe("single enumeration lists (#729)", () => {
  it("finds no copy of an enumeration outside shared/enumerations.ts", () => {
    const files = readdirSync(root, { recursive: true, encoding: "utf8" })
      .map(file => file.replaceAll("\\", "/"))
      .filter(file => /\.tsx?$/.test(file) && !/\.(?:test|spec)\.tsx?$/.test(file) && file !== home);
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap(file => copies(file, readFileSync(join(root, file), "utf8")))).toEqual([]);
  });

  it("detects a reintroduced list or union", () => {
    expect(copies("x.ts", `const a = z.enum(["SCOPE_REMOVED", "REPLACED", "CREATED_IN_ERROR"]);
      type B = "GROUP" | "WORK_PACKAGE" | null;
      const fine = ["ACTIVE", "ARCHIVED"];`)).toEqual(["x.ts:1 copies retiredReasons", "x.ts:2 copies scopeNodeTypes"]);
  });

  it("drives the database enums", () => {
    expect(changeReasonCodeEnum.enumValues).toEqual(enumerations.changeReasonCodes);
    expect(retiredReasonEnum.enumValues).toEqual(enumerations.retiredReasons);
    expect(lifecycleStateEnum.enumValues).toEqual(enumerations.lifecycleStates);
    expect(scopeNodeTypeEnum.enumValues).toEqual(enumerations.scopeNodeTypes);
    expect(contractTypeEnum.enumValues).toEqual(enumerations.contractTypes);
    expect(changeSourceTypeEnum.enumValues).toEqual(enumerations.changeSourceTypes);
    expect(metricCategoryEnum.enumValues).toEqual(enumerations.metricCategories);
    expect(componentSourceKindEnum.enumValues).toEqual(enumerations.componentSourceKinds);
    expect(actorAssuranceEnum.enumValues).toEqual(enumerations.actorAssurances);
    expect(enumerations.transferReasonCodes).toEqual(enumerations.changeReasonCodes.filter(code => code !== "LEGACY_IMPORT"));
  });
});
