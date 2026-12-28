import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import { sharedDatabaseCredential } from "./serial-group-protocol";
import { staticPropertyName } from "./serial-group-syntax";

function parseSource(path: string, text = readFileSync(path, "utf8")): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
}

function visitSource(source: ts.SourceFile, check: (node: ts.Node) => void): void {
  const visit = (node: ts.Node) => {
    check(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
}

function accessedPropertyName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
}

function isUrlReference(expression: ts.Expression): boolean {
  const reference = unwrapExpression(expression);
  return ts.isIdentifier(reference) ? reference.text === "URL" : accessedPropertyName(reference) === "URL";
}

function directlyParsesUrl(node: ts.Node): boolean {
  if (ts.isNewExpression(node)) return isUrlReference(node.expression);
  if (!ts.isCallExpression(node)) return false;
  const callee = unwrapExpression(node.expression);
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false;
  const method = accessedPropertyName(callee);
  return (method === "parse" || method === "canParse") && isUrlReference(callee.expression);
}

function directlyReadsDatabaseUrl(node: ts.Node): boolean {
  // Check the key even on an alias of process.env or a passed-in environment.
  const key = ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)
    ? staticPropertyName(node.propertyName ?? node.name)
    : accessedPropertyName(node);
  return key !== undefined && key.endsWith("_URL") && sharedDatabaseCredential.test(key);
}

const urlValidator = "validateVerificationDatabaseUrl";
const gateValidator = "validateGateDatabases";
it.each([
  ["scripts/dev/verify.ts", [gateValidator, urlValidator]],
  ["scripts/dev/verify-tiered.ts", [gateValidator]],
  ["src/verification/gate-databases.ts", [urlValidator]],
  ["src/verification/recovery-environment.ts", [urlValidator]],
  ["tests/serial-group-resources.ts", [urlValidator]],
  ["tests/e2e/global-setup.ts", [urlValidator]],
  ["tests/e2e/entra-access-seed.ts", [urlValidator]],
  ["tests/e2e/v0-acceptance/global-setup.ts", [urlValidator]],
] as const)("keeps verification URL parsing behind the shared validator in %s", (path, validators) => {
  const calls = new Set<string>();
  visitSource(parseSource(path), node => {
    if (ts.isCallExpression(node)) calls.add(node.expression.getText());
    if (directlyParsesUrl(node) || directlyReadsDatabaseUrl(node)) expect.fail(`${path} bypasses the validator with ${node.getText()}.`);
  });
  for (const validator of validators) expect(calls, path).toContain(validator);
});

it.each([
  "new URL(connection)",
  "new globalThis.URL(connection)",
  "new (globalThis as any).URL(connection)",
  "URL.parse(connection)",
  "URL.canParse(connection)",
  'URL["parse"](connection)',
  'URL["canParse"](connection)',
])("detects URL parsing that bypasses the validator in %s", code => {
  const source = parseSource("synthetic.ts", `${code};`);
  const statement = source.statements[0]!;
  expect(ts.isExpressionStatement(statement) && directlyParsesUrl(statement.expression)).toBe(true);
});

it.each([
  "process.env.E2E_DATABASE_URL;",
  'environment["E2E_FRESH_DATABASE_URL"];',
  "const { E2E_APP_DATABASE_URL: applicationUrl } = environment;",
])("detects direct database URL reads in %s", code => {
  const matches: string[] = [];
  visitSource(parseSource("synthetic.ts", code), node => {
    if (directlyReadsDatabaseUrl(node)) matches.push(node.getText());
  });
  expect(matches).toHaveLength(1);
});

it("uses the shared serial-group admin variable name in preflight and setup", () => {
  for (const path of ["scripts/dev/verify.ts", "tests/serial-group-resources.ts"]) {
    let callsHelper = false;
    visitSource(parseSource(path), node => {
      if (ts.isCallExpression(node) && node.expression.getText() === "serialGroupAdminVariable") callsHelper = true;
      if (ts.isTemplateExpression(node)) expect(node.head.text, path).not.toContain("UNIT_SERIAL_");
    });
    expect(callsHelper, path).toBe(true);
  }
});

function unwrapExpression(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression)
    || ts.isSatisfiesExpression(expression) || ts.isTypeAssertionExpression(expression) || ts.isNonNullExpression(expression)) {
    expression = expression.expression;
  }
  return expression;
}

function isNumericLiteral(expression: ts.Expression): boolean {
  const value = unwrapExpression(expression);
  return ts.isNumericLiteral(value)
    || (ts.isPrefixUnaryExpression(value)
      && (value.operator === ts.SyntaxKind.MinusToken || value.operator === ts.SyntaxKind.PlusToken)
      && ts.isNumericLiteral(unwrapExpression(value.operand)));
}

function numericPoolCapLines(source: ts.SourceFile): number[] {
  const lines: number[] = [];
  visitSource(source, node => {
    if (!ts.isNewExpression(node)) return;
    const callee = unwrapExpression(node.expression);
    const isPool = (ts.isIdentifier(callee) && callee.text === "Pool")
      || (ts.isPropertyAccessExpression(callee) && callee.name.text === "Pool");
    if (!isPool) return;
    const argument = node.arguments?.[0];
    if (!argument) return;
    const options = unwrapExpression(argument);
    if (!ts.isObjectLiteralExpression(options)) return;
    for (const property of options.properties) {
      if (ts.isPropertyAssignment(property) && staticPropertyName(property.name) === "max" && isNumericLiteral(property.initializer)) {
        lines.push(source.getLineAndCharacterOfPosition(property.getStart(source)).line + 1);
      }
    }
  });
  return lines;
}

it("keeps numeric PostgreSQL pool caps in src/db/pool-limits.ts", () => {
  const violations: string[] = [];
  for (const root of ["src", "scripts", "tests"]) {
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      const path = `${entry.parentPath}/${entry.name}`;
      if (path === "src/db/pool-limits.ts") continue;
      for (const line of numericPoolCapLines(parseSource(path))) violations.push(`${path}:${line}`);
    }
  }
  expect(violations.sort()).toEqual([]);
});

it("detects a numeric cap on pg.Pool and allows a named cap", () => {
  const source = parseSource("synthetic.ts", "new pg.Pool({ max: 5 });\nnew pg.Pool({ max: LIMIT });");
  expect(numericPoolCapLines(source)).toEqual([1]);
});
