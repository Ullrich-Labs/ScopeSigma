import ts from "typescript";

export function staticPropertyName(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  if (ts.isComputedPropertyName(node) && ts.isStringLiteralLike(node.expression)) return node.expression.text;
}

function isEnvironment(node: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
    && node.expression.text === "process" && node.name.text === "env";
}

export function environmentAccessKey(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node) && isEnvironment(node.expression)) return node.name.text;
  if (ts.isElementAccessExpression(node) && isEnvironment(node.expression)
    && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
}

/** Visit static dot, bracket and destructured process.env keys. */
export function visitEnvironmentKeys(tree: ts.SourceFile, onKey: (key: string, local?: ts.Identifier) => void): void {
  const visit = (node: ts.Node) => {
    const key = environmentAccessKey(node);
    if (key !== undefined) onKey(key);
    if (ts.isVariableDeclaration(node) && node.initializer && isEnvironment(node.initializer) && ts.isObjectBindingPattern(node.name)) {
      for (const element of node.name.elements) {
        if (element.dotDotDotToken) continue;
        const key = staticPropertyName(element.propertyName ?? element.name);
        if (key !== undefined) onKey(key, ts.isIdentifier(element.name) && !element.initializer ? element.name : undefined);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
}
