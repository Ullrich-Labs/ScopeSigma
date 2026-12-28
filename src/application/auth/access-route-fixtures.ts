import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

/**
 * POST routes that only read (#744: the body carries a selection a URL cannot). They pass the request guard and,
 * signed in, the session check, but need no local actor and are classified as read access. Add a route only with a
 * test that it writes nothing.
 */
export const READ_ONLY_POST_ROUTES = new Set(["/api/projects/[projectId]/export/jira", "/api/projects/[projectId]/export/msproject"]);

export const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

export function allRouteMethods() {
  const root = resolve("src/app");
  return readdirSync(root, { recursive: true, encoding: "utf8" }).filter(file => file.endsWith("/route.ts"))
    .sort().flatMap(file => {
      const path = "/" + file.slice(0, -"/route.ts".length);
      const tree = ts.createSourceFile(file, readFileSync(resolve(root, file), "utf8"), ts.ScriptTarget.Latest, true);
      return tree.statements.flatMap(statement => {
        const exported = ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
        const names = exported && ts.isVariableStatement(statement) ? statement.declarationList.declarations.map(d => d.name.getText(tree))
          : exported && ts.isFunctionDeclaration(statement) ? [statement.name?.text]
          : ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)
            ? statement.exportClause.elements.map(e => e.name.text) : [];
        return names.flatMap(method => method && methods.has(method) ? [{ path, method, file }] : []);
      });
    });
}
