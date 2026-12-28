import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mutationAccess } from "@/application/project-access";
import { requestActor } from "@/application/request-actor";
import * as signInConfig from "@/config/sign-in";
import * as session from "./session";

const root = resolve("src");
const actorEntry = join(root, "application/request-actor.ts");
const authRoutes = join(root, "app/api/auth/");
const sourceFiles = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter(file => /(?<!\.test)\.tsx?$/.test(file)).sort()
  .map(file => join(root, file));

const writes = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const diagnosticsEntry = join(root, "application/diagnostics/http.ts");
const accessEntry = join(root, "application/project-access.ts");
const signOutEntry = join(root, "application/auth/http.ts");

function readModule(file: string, source = readFileSync(file, "utf8")) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const bindings = new Map<string, ts.Node>();
  const imports = new Map<string, { file: string; name: string }>();
  const exports = new Map<string, string>();
  for (const statement of tree.statements) {
    const exported = ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      bindings.set(statement.name.text, statement.body);
      if (exported) exports.set(ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ? "default" : statement.name.text, statement.name.text);
    } else if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (!ts.isIdentifier(name)) continue;
        if (initializer) bindings.set(name.text, initializer);
        if (exported) exports.set(name.text, name.text);
      }
    } else if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const path = statement.moduleSpecifier.text;
      const named = statement.importClause?.namedBindings;
      if (!named || !ts.isNamedImports(named) || statement.importClause?.isTypeOnly || !/^(@\/|\.)/.test(path)) continue;
      const moduleFile = (path.startsWith("@/") ? resolve(root, path.slice(2)) : resolve(dirname(file), path)) + ".ts";
      for (const specifier of named.elements) {
        if (!specifier.isTypeOnly) imports.set(specifier.name.text, { file: moduleFile, name: (specifier.propertyName ?? specifier.name).text });
      }
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      // A route-wide re-export gives the guard no individual handler to inspect.
      if (!statement.exportClause) {
        if (file.endsWith("/route.ts")) throw new Error(`Use explicit handler exports in ${file}`);
        continue;
      }
      if (!ts.isNamedExports(statement.exportClause)) continue;
      for (const specifier of statement.exportClause.elements) {
        if (!specifier.isTypeOnly) exports.set(specifier.name.text, (specifier.propertyName ?? specifier.name).text);
      }
    }
  }
  return { bindings, imports, exports };
}

function checksActor(source: ReturnType<typeof readModule>, handler: string, signOut = false, allowHandlerModule = true): boolean {
  const visited = new Set<ts.Node>();
  function checks(node: ts.Node | undefined, handlerValue = false): boolean {
    if (!node || visited.has(node)) return false;
    visited.add(node);
    if (ts.isIdentifier(node)) {
      return connects(node.text);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      const imported = source.imports.get(name);
      if (imported?.file === diagnosticsEntry && imported.name === "withDiagnostics") {
        return handlerValue && checks(node.arguments[1], true);
      }
      if (imported?.file === accessEntry && imported.name === "withProjectAccess") {
        return handlerValue && checks(node.arguments[1], true);
      }
      if (imported?.file === accessEntry && imported.name === "withSystemAdmin") {
        return handlerValue && checks(node.arguments[0], true);
      }
      if (imported?.file === actorEntry && imported.name === "withSignedInActor") return handlerValue && !signOut;
      if (connects(name)) return true;
    }
    if (ts.isFunctionDeclaration(node)) return false;
    return node.forEachChild(child => !ts.isIdentifier(child) && checks(child) ? true : undefined) === true;
  }
  function connects(name: string): boolean {
    const imported = source.imports.get(name);
    if (!imported) return checks(source.bindings.get(name), true);
    // The shared actor guards call requestActor for Entra and preserve local behavior.
    if (imported.file === actorEntry) return !signOut && ["requestActor", "requireSignedInActor"].includes(imported.name);
    if (signOut && imported.file === signOutEntry) return imported.name === "signOutResponse";
    // Only the handler module itself can satisfy the guard, not its imports.
    return allowHandlerModule && existsSync(imported.file)
      && checksActor(readModule(imported.file), imported.name, signOut, false);
  }
  return connects(handler);
}

it("routes every HTTP write through request-actor or the dedicated sign-in protocol", () => {
  let count = 0;
  for (const route of sourceFiles.filter(file => file.endsWith("/route.ts"))) {
    const source = readModule(route);
    for (const [method, handler] of source.exports) {
      if (!writes.has(method)) continue;
      count++;
      const signOut = route === join(authRoutes, "sign-out/route.ts") && method === "POST";
      expect(checksActor(source, handler, signOut), `${method} ${route}`).toBe(true);
    }
  }
  expect(count).toBeGreaterThan(10);
});

it("rejects a write handler that only shares a file or an import with a guarded handler", () => {
  const source = readModule("fixture.ts", `
    import { requestActor } from "@/application/request-actor";
    import { assertActorPresent, withSignedInActor } from "@/application/request-actor";
    export const POST = () => requestActor(db, request);
    export const DELETE = () => assertActorPresent(request);
    export const PATCH = () => { withSignedInActor(write); return write(); };
  `);
  expect(checksActor(source, source.exports.get("POST")!)).toBe(true);
  expect(checksActor(source, source.exports.get("DELETE")!)).toBe(false);
  expect(checksActor(source, source.exports.get("PATCH")!)).toBe(false);
});

it("centralizes server-side reads of local attribution headers in request-actor", () => {
  for (const file of sourceFiles) {
    if (file === actorEntry || file.startsWith(join(root, "features/"))) continue;
    const source = readFileSync(file, "utf8");
    expect(source, file).not.toMatch(/X-ScopeSigma-Actor-(?:Key|Name)|from ["'][^"']*local-attribution["']/i);
  }
});

const accessExempt: Record<string, string> = {
  "/api/about": "Release metadata, protected by the sign-in proxy",
  "/api/health": "Public readiness probe",
  "/third-party-notices": "Bundled licenses, protected by the sign-in proxy",
  "/api/auth/sign-in": "Starts authentication",
  "/api/auth/sign-out": "Ends authentication",
  "/api/auth/callback/microsoft-entra-id": "Completes authentication",
  "/sign-in": "Sign-in screen",
  "/signed-out": "Sign-out landing and front-channel logout",
  "/api/calculators": "Installation catalogue, protected by the sign-in proxy",
  "/api/calculators/[calculatorId]": "Installation catalogue, protected by the sign-in proxy",
  "/api/diagnostics/counts": "Aggregate status, protected by the sign-in proxy",
  "/api/diagnostics/status": "Operational status, protected by the sign-in proxy",
  "/api/diagnostics/client-events": "Own browser events only",
  "/api/admin/status": "Admin password configuration status only, protected by the sign-in proxy",
};

function reachesAccess(file: string, symbol: string, accepted: Set<string>, seen = new Set<string>()): boolean {
  const key = file + ":" + symbol;
  if (seen.has(key) || !existsSync(file)) return false;
  seen.add(key);
  if (file === accessEntry && accepted.has(symbol)) return true;
  const parsed = readModule(file);
  function uses(name: string): boolean {
    if (file === accessEntry && accepted.has(name)) return true;
    const imported = parsed.imports.get(name);
    return imported ? reachesAccess(imported.file, imported.name, accepted, seen) : walk(parsed.bindings.get(name));
  }
  const visited = new Set<ts.Node>();
  function walk(node: ts.Node | undefined): boolean {
    if (!node || visited.has(node)) return false;
    visited.add(node);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (uses(node.expression.text)) return true;
      if (parsed.imports.get(node.expression.text)?.file === diagnosticsEntry) return walk(node.arguments[1]);
    }
    if (ts.isIdentifier(node) && uses(node.text)) return true;
    return node.forEachChild(child => walk(child) ? true : undefined) === true;
  }
  return uses(parsed.exports.get(symbol) ?? symbol);
}

it("T17: every route method and server page reaches the project access entry point or declares an exemption", () => {
  const app = join(root, "app");
  const projectChecks = new Set(["withProjectAccess", "authorizeProject", "lockProjectForWrite"]);
  const checks = new Set([...projectChecks, "pageAccess", "visibleProjectsWhere", "authorizeSystemAdmin", "requestAccess"]);
  for (const file of sourceFiles.filter(file => file.startsWith(app) && /\/(route\.ts|page\.tsx)$/.test(file))) {
    const path = file.slice(app.length).replace(/\/(route\.ts|page\.tsx)$/, "") || "/";
    const scoped = path.startsWith("/api/projects/[projectId]") || path.startsWith("/projects/[projectId]");
    if (!scoped && accessExempt[path]) continue;
    const mod = readModule(file);
    const handlers = file.endsWith("page.tsx") ? ["default"] : [...mod.exports.keys()].filter(m => writes.has(m) || ["GET", "HEAD", "OPTIONS"].includes(m));
    for (const method of handlers) {
      expect(reachesAccess(file, method, scoped ? projectChecks : checks), `${method} ${path}`).toBe(true);
    }
  }
});

it("T18: project locks and grant queries have one application entry point", () => {
  for (const file of sourceFiles) {
    if (file === accessEntry || file.startsWith(join(root, "db/schema/"))) continue;
    const source = readFileSync(file, "utf8");
    expect(source, file).not.toMatch(/\b(?:projectAccessGrants|systemAdminGrants)\b/);
    expect(source, file).not.toMatch(/\.from\(\s*(?:\w+\.)?projects\s*\)(?:(?!;)[\s\S])*?\.for\(\s*["'](?:update|share)["']|\bfrom\s+(?:public\.)?projects\b(?:(?![;`])[\s\S])*?\bfor\s+(?:update|share)\b/i);
    expect(source, file).not.toMatch(/\b(?:from|join|into|update)\s+(?:public\.)?(?:project_access_grants|system_admin_grants)\b/i);
  }
});

it("guards template listing, settings and creation through project access", () => {
  const app = join(root, "app/api/projects");
  expect(reachesAccess(join(app, "templates/route.ts"), "GET", new Set(["requestAccess"]))).toBe(true);
  expect(reachesAccess(join(app, "[projectId]/template/route.ts"), "POST", new Set(["withProjectAccess"]))).toBe(true);
  expect(reachesAccess(join(app, "route.ts"), "POST", new Set(["requestAccess"]))).toBe(true);
});

it("rejects access belonging to another principal when authorizing a verified mutation", () => {
  const actor = { userId: "00000000-0000-7000-8000-000000000001", assurance: "ENTRA_VERIFIED" } as const;
  const access = { mode: "entra", userId: "00000000-0000-7000-8000-000000000002" } as const;

  expect(() => mutationAccess(actor, access)).toThrow(expect.objectContaining({ code: "SIGN_IN_REQUIRED", httpStatus: 401 }));
});

describe("signed-in request attribution", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["X-ScopeSigma-Actor-Key", "00000000-0000-7000-8000-000000000003"],
    ["X-ScopeSigma-Actor-Name", "Synthetic actor"],
  ])("rejects a signed-in request with only %s", async (header, value) => {
    const origin = "https://example.test";
    const configuration = signInConfig.readSignInConfiguration({
      SCOPESIGMA_SIGN_IN: "entra",
      SCOPESIGMA_ENTRA_TENANT_ID: "00000000-0000-7000-8000-000000000001",
      SCOPESIGMA_ENTRA_CLIENT_ID: "00000000-0000-7000-8000-000000000002",
      SCOPESIGMA_ENTRA_CLIENT_SECRET: "synthetic",
      SCOPESIGMA_PUBLIC_ORIGIN: origin,
      SCOPESIGMA_ALLOWED_HOSTS: "example.test",
    });
    vi.spyOn(signInConfig, "readSignInConfiguration").mockReturnValue(configuration);
    vi.spyOn(session, "verifiedSession").mockResolvedValue({
      userId: "00000000-0000-7000-8000-000000000004", name: "Signed-in member",
    });
    const request = new Request(origin, { headers: { Cookie: `${session.sessionCookie}=test-session`, [header]: value } });
    const database = {} as Parameters<typeof requestActor>[0];
    await expect(requestActor(database, request)).rejects.toMatchObject({ code: "LOCAL_ACTOR_REJECTED", httpStatus: 400 });
  });
});
