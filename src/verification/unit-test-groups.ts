import ts from "typescript";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  clusterDatabaseKeys, clusterUrlKeys, fixedDatabaseName, serialGroupHost, serialGroupName,
  sharedDatabaseCredential, workerDatabaseUrls,
} from "./serial-group-protocol";
import { environmentAccessKey, staticPropertyName, visitEnvironmentKeys } from "./serial-group-syntax";
import { verificationDatabaseEndpoint } from "../config/verification-database-url";
import { fixtureFileDigest, literalShellWords, processFixtureFiles, subprocessApis } from "./unit-test-fixtures";
import { referenceClosure, resolveReference, valueReferences } from "./gate-slow-list";
import { globToRegExp } from "./gate-tier";

export { fixtureFileDigest } from "./unit-test-fixtures";

export interface SerialGroup { resource: string; files: readonly string[]; fixtureRoots?: Readonly<Record<string, string>> }
export interface UnitTestGroups { parallel: readonly string[]; dbIsolated: readonly string[]; serialGroups?: Record<string, SerialGroup> }
interface UnitTestDurations { sourceRevision: string; durationMs: Readonly<Record<string, number>> }

/** Opt-in scheduling: unknown/new files always retain serial isolation. */
export function unitTestGroup(file: string, groups: UnitTestGroups): string {
  if (groups.parallel.includes(file)) return "pure";
  if (groups.dbIsolated.includes(file)) return "db-isolated";
  for (const [name, group] of Object.entries(groups.serialGroups ?? {})) if (group.files.includes(file)) return `serial-${name}`;
  return "serial";
}

/** Follow indirect references so a wrapper cannot hide a test-support dependency. */
export function parallelDatabaseSupport(files: ReadonlySet<string>, read: (file: string) => string, start: string): string[] {
  return [...referenceClosure(start, files, read)].filter(file => file.startsWith("tests/") || file.endsWith(".integration.test.ts"));
}

/** Validate the complete unit inventory before scheduling any grouped run. */
export function unitGroupProblems(
  groups: UnitTestGroups,
  durations: UnitTestDurations,
  performanceFiles: readonly string[],
  files: ReadonlySet<string>,
  read: (file: string) => string,
): string[] {
  // Serial fixture bindings can also reference files under docs/.
  const sourceFiles = new Set([...files].filter(file => !file.startsWith("docs/")));
  const problems: string[] = [];
  for (const file of groups.parallel) {
    for (const dependency of parallelDatabaseSupport(sourceFiles, read, file)) {
      problems.push(`${file}: parallel import closure reaches database test support ${dependency}`);
    }
  }
  problems.push(...dbIsolatedProblems(groups, performanceFiles, sourceFiles, read));

  const measured = new Map(Object.entries(durations.durationMs));
  const reviewed = [...groups.dbIsolated, ...Object.values(groups.serialGroups ?? {}).flatMap(group => group.files)];
  for (const file of reviewed) {
    if (!measured.has(file)) problems.push(`${file}: missing reviewed unit test duration`);
  }
  for (const [file, duration] of measured) {
    if (!/^src\/.*\.test\.ts$/.test(file) || !files.has(file) || performanceFiles.includes(file)) {
      problems.push(`${file}: recorded duration must refer to a current unit test outside the performance lane`);
    }
    if (!Number.isFinite(duration) || duration <= 0) problems.push(`${file}: recorded duration must be positive and finite`);
  }
  if (typeof durations.sourceRevision !== "string" || !/^[0-9a-f]{40}$/.test(durations.sourceRevision)) {
    problems.push("Unit test durations must record a 40-character git revision");
  }

  return [...problems, ...serialGroupProblems(groups, performanceFiles, files, read)];
}

const directoryApis = new Set(["readdir", "readdirSync", "opendir", "opendirSync", "glob", "globSync", "Dir"]);
// The first argument to link/symlink also must stay inside the sandbox.
const writeDestinations = new Map<string, readonly number[]>([
  ...["writeFile", "writeFileSync", "appendFile", "appendFileSync", "createWriteStream", "mkdir", "mkdirSync",
    "mkdtemp", "mkdtempSync", "open", "openSync", "rm", "rmSync", "rmdir", "rmdirSync", "unlink", "unlinkSync",
    "truncate", "truncateSync", "chmod", "chmodSync", "chown", "chownSync", "utimes", "utimesSync",
    "lchmod", "lchmodSync", "lchown", "lchownSync", "lutimes", "lutimesSync"].map(name => [name, [0]] as const),
  ...["copyFile", "copyFileSync", "cp", "cpSync"].map(name => [name, [1]] as const),
  ...["rename", "renameSync", "link", "linkSync", "symlink", "symlinkSync"].map(name => [name, [0, 1]] as const),
]);
const filesystemCandidates = new RegExp(`\\b(?:fs|${[...writeDestinations.keys()].join("|")})\\b`);
const supportFile = (file: string) => /(?:\.test\.[cm]?[jt]sx?$|^(?:tests|scripts)\/)/.test(file);
const rewrittenUrls: ReadonlySet<string> = new Set(workerDatabaseUrls);

function isConstDeclaration(node: ts.Node): node is ts.VariableDeclaration {
  return ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent)
    && !!(node.parent.flags & ts.NodeFlags.Const);
}

function wrapsExpression(node: ts.Node) {
  return ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)
    || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node);
}

/** Bind one file in memory to resolve lexical names without loading its imports. */
function staticBindings(tree: ts.SourceFile) {
  let checker: ts.TypeChecker | undefined;
  const symbolAt = (identifier: ts.Identifier): ts.Symbol | undefined => {
    if (!checker) {
      const options: ts.CompilerOptions = { noLib: true, noResolve: true, allowJs: true, types: [] };
      const host = ts.createCompilerHost(options);
      host.getSourceFile = file => file === tree.fileName ? tree : undefined;
      host.fileExists = file => file === tree.fileName;
      host.readFile = file => file === tree.fileName ? tree.text : undefined;
      checker = ts.createProgram([tree.fileName], options, host).getTypeChecker();
    }
    const parent = identifier.parent;
    if (ts.isShorthandPropertyAssignment(parent) && identifier === parent.name) return checker.getShorthandAssignmentValueSymbol(parent);
    if (ts.isExportSpecifier(parent) && identifier === (parent.propertyName ?? parent.name)) return checker.getExportSpecifierLocalTargetSymbol(parent);
    return checker.getSymbolAtLocation(identifier);
  };
  const declaration = (identifier: ts.Identifier): ts.Declaration | undefined => {
    const declarations = symbolAt(identifier)?.declarations;
    return declarations?.length === 1 ? declarations[0] : undefined;
  };
  let assignments: Map<ts.Symbol, ts.Expression[]> | undefined;
  const assignedValues = (identifier: ts.Identifier): readonly ts.Expression[] => {
    const symbol = symbolAt(identifier);
    if (!symbol) return [];
    if (!assignments) {
      assignments = new Map();
      const visit = (node: ts.Node) => {
        if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left)
          && [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken].includes(node.operatorToken.kind)) {
          const target = symbolAt(node.left);
          if (target) {
            if (!assignments!.has(target)) assignments!.set(target, []);
            assignments!.get(target)!.push(node.right);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(tree);
    }
    return assignments.get(symbol) ?? [];
  };
  const isGlobal = (expression: ts.Expression, name: string) => ts.isIdentifier(expression) && expression.text === name && !symbolAt(expression)?.declarations?.length;
  const resolveAlias = (expression: ts.Expression, initializers: "const" | "all" = "const"): ts.Expression => {
    const seen = new Set<ts.Node>();
    while (true) {
      if (wrapsExpression(expression)) {
        expression = expression.expression;
        continue;
      }
      if (!ts.isIdentifier(expression)) return expression;
      const binding = declaration(expression);
      if (!binding || !ts.isVariableDeclaration(binding) || !binding.initializer || seen.has(binding)
        || (initializers === "const" && !isConstDeclaration(binding))) return expression;
      seen.add(binding);
      expression = binding.initializer;
    }
  };
  return { declaration, declarations: (identifier: ts.Identifier) => symbolAt(identifier)?.declarations ?? [], assignedValues, isGlobal, resolveAlias };
}

type StaticBindings = ReturnType<typeof staticBindings>;

function objectBinding(element: ts.BindingElement, stable = true) {
  const properties: string[] = [];
  let node: ts.Node = element;
  while (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    if (stable && (node.initializer || node.dotDotDotToken)) return;
    const property = staticPropertyName(node.propertyName ?? node.name);
    if (stable && property === undefined) return;
    properties.unshift(node.dotDotDotToken ? "*" : property ?? "*");
    node = node.parent.parent;
  }
  if (ts.isVariableDeclaration(node) && node.initializer && (!stable || isConstDeclaration(node))) return { initializer: node.initializer, properties };
}

function accessedMember(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
}

const defaultImport = "\0default import";
const unresolvedExportMember = "\0unresolved export member";

/** Follow member accesses back to imports. The "possible" mode is detection only. */
function* moduleReferences(
  expression: ts.Expression,
  bindings: StaticBindings,
  initializers: "const" | "all" | "connection" | "possible",
  seen = new Set<ts.Expression>(),
): Generator<string[], void> {
  const possible = initializers === "possible";
  const value = bindings.resolveAlias(expression, initializers === "all" ? "all" : "const");
  if (seen.has(value)) return;
  seen = new Set(seen).add(value);
  if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
    const member = accessedMember(value);
    if (member !== undefined || possible) for (const base of moduleReferences(value.expression, bindings, initializers, seen)) {
      yield [...base, member ?? "*"];
    }
  }
  if (possible && ts.isConditionalExpression(value)) {
    yield* moduleReferences(value.whenTrue, bindings, initializers, seen);
    yield* moduleReferences(value.whenFalse, bindings, initializers, seen);
  }
  if ((possible || initializers === "connection") && ts.isAwaitExpression(value)) {
    yield* moduleReferences(value.expression, bindings, initializers, seen);
  }
  if (ts.isCallExpression(value) && (bindings.isGlobal(value.expression, "require")
    || (value.expression.kind === ts.SyntaxKind.ImportKeyword && (possible
      || (initializers === "connection" && ts.isAwaitExpression(value.parent)))))) {
    const argument = value.arguments[0];
    const specifier = argument && (possible ? bindings.resolveAlias(argument) : argument);
    if (value.arguments.length === 1 && specifier && ts.isStringLiteralLike(specifier)) yield [specifier.text];
  }
  if (!ts.isIdentifier(value)) return;
  const binding = bindings.declaration(value);
  if (!possible) {
    if (binding) yield* declarationReferences(binding, bindings, initializers, seen);
  } else {
    for (const declaration of bindings.declarations(value)) yield* declarationReferences(declaration, bindings, initializers, seen);
    for (const assigned of bindings.assignedValues(value)) yield* moduleReferences(assigned, bindings, initializers, seen);
  }
}

function* declarationReferences(binding: ts.Declaration, bindings: StaticBindings, mode: "const" | "all" | "connection" | "possible", seen: Set<ts.Expression>): Generator<string[], void> {
  if (mode === "possible" && ts.isVariableDeclaration(binding) && binding.initializer) {
    yield* moduleReferences(binding.initializer, bindings, mode, seen);
  }
  if (ts.isBindingElement(binding)) {
    if (mode === "possible" && binding.initializer) yield* moduleReferences(binding.initializer, bindings, mode, seen);
    const object = objectBinding(binding, mode !== "possible");
    if (object) for (const base of moduleReferences(object.initializer, bindings, mode, seen)) yield [...base, ...object.properties];
  }
  if (ts.isImportEqualsDeclaration(binding) && !binding.isTypeOnly && ts.isExternalModuleReference(binding.moduleReference)
    && ts.isStringLiteralLike(binding.moduleReference.expression)) yield [binding.moduleReference.expression.text];
  const clause = ts.isImportSpecifier(binding) ? binding.parent.parent : ts.isNamespaceImport(binding) ? binding.parent : binding;
  if (ts.isImportClause(clause) && !clause.isTypeOnly && ts.isImportDeclaration(clause.parent)
    && ts.isStringLiteralLike(clause.parent.moduleSpecifier)) {
    const specifier = clause.parent.moduleSpecifier.text;
    if (ts.isImportClause(binding)) yield [specifier, defaultImport];
    else if (!ts.isImportSpecifier(binding)) yield [specifier];
    else if (!binding.isTypeOnly) {
      const imported = (binding.propertyName ?? binding.name).text;
      yield [specifier, imported];
    }
  }
}

/**
 * Hazard lookups (path, pg) follow every initializer: recognising a module only adds checks.
 * Proof lookups (os.tmpdir, fs.mkdtempSync) pass "const", so a reassignable binding never proves privacy.
 */
function moduleBindings(bindings: StaticBindings, modules: RegExp, members: readonly string[], namespace?: string, initializers: "const" | "all" = "all") {
  return (expression: ts.Expression): string | undefined => {
    const reference = moduleReferences(expression, bindings, initializers).next().value;
    if (!reference) return;
    const [specifier, ...properties] = reference;
    // A default import and an explicit .default member can have different runtime shapes.
    if (properties[0] === defaultImport) properties.shift();
    const [first, second] = properties;
    if (specifier === undefined || !modules.test(specifier)) return;
    const member = properties.length === 1 ? first : properties.length === 2 && first === namespace ? second : undefined;
    if (member !== undefined && members.includes(member)) return member;
  };
}

type InspectedModule = { tree: ts.SourceFile; bindings: StaticBindings };

/** Follow an object export through the actual member used by the consumer. */
function* valueMemberReferences(expression: ts.Expression, members: readonly string[], bindings: StaticBindings,
  seen = new Set<ts.Expression>(), memberValue = false): Generator<string[], void> {
  const value = bindings.resolveAlias(expression);
  if (seen.has(value)) return;
  const chain = new Set(seen).add(value);
  const [member, ...rest] = members;
  if (member !== undefined && ts.isObjectLiteralExpression(value)) {
    for (const property of value.properties) {
      if (ts.isSpreadAssignment(property)) {
        yield* valueMemberReferences(property.expression, members, bindings, chain, true);
        continue;
      }
      const name = property.name && staticPropertyName(property.name);
      if (name !== undefined && member !== "*" && name !== member) continue;
      const expression = ts.isPropertyAssignment(property) ? property.initializer
        : ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
      if (expression) yield* valueMemberReferences(expression, rest, bindings, chain, true);
      else yield [unresolvedExportMember];
    }
    return;
  }
  const references = [...moduleReferences(value, bindings, "possible")];
  for (const reference of references) yield [...reference, ...members];
  if ((memberValue || member !== undefined) && !references.length && !ts.isStringLiteralLike(value) && !ts.isNumericLiteral(value)
    && !ts.isObjectLiteralExpression(value) && !ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) {
    yield [unresolvedExportMember];
  }
}

function* commonJsReferences(assignment: ts.BinaryExpression, bindings: StaticBindings, members: readonly string[]): Generator<string[], void> {
  if (assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
  const [member, ...rest] = members;
  const left = assignment.left;
  const commonJsName = (value: ts.Expression, name: string) => ts.isIdentifier(value) && value.text === name
    && bindings.declarations(value).every(declaration => ts.isBinaryExpression(declaration) || ts.isPropertyAccessExpression(declaration));
  const moduleExports = (value: ts.Expression) => (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value))
    && accessedMember(value) === "exports" && commonJsName(value.expression, "module");
  if (moduleExports(left)) {
    yield* valueMemberReferences(assignment.right, member === "default" ? rest : members, bindings);
  } else if ((ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left))
    && (moduleExports(left.expression) || commonJsName(left.expression, "exports"))) {
    const name = accessedMember(left);
    const [requested, ...tail] = member === "default" ? rest : members;
    if (requested === name || requested === "*" || name === undefined) yield* valueMemberReferences(assignment.right, tail, bindings, undefined, true);
  }
}

/** Exact subprocess proofs only follow immutable ESM bindings. */
function* exportedReferences({ tree, bindings }: InspectedModule, members: readonly string[], mode: "const" | "possible"): Generator<string[], void> {
  const [member, ...rest] = members;
  const matches = (name: string) => member === name || (mode === "possible" && member === "*");
  const localReferences = function* (value: ts.Expression) {
    if (mode === "possible") yield* valueMemberReferences(value, rest, bindings);
    else for (const reference of moduleReferences(value, bindings, mode)) yield [...reference, ...rest];
  };
  const stars = tree.statements.filter(statement => ts.isExportDeclaration(statement) && !statement.isTypeOnly && !statement.exportClause);
  const canProveStar = stars.length === 1 && tree.statements.every(statement => {
    if (statement === stars[0] || ts.isImportDeclaration(statement)) return true;
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (statement.isTypeOnly) return true;
      if (clause && ts.isNamedExports(clause)) return !clause.elements.some(item => !item.isTypeOnly && matches(item.name.text));
      if (clause && ts.isNamespaceExport(clause)) return !matches(clause.name.text);
    }
    return !ts.canHaveModifiers(statement) || !ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
  });
  for (const statement of tree.statements) {
    if (ts.isExportAssignment(statement) && matches("default") && mode === "possible") {
      yield* valueMemberReferences(statement.expression, rest, bindings);
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      const specifier = statement.moduleSpecifier && ts.isStringLiteralLike(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined;
      const clause = statement.exportClause;
      if (!clause && specifier && member && member !== "default" && (mode === "possible" || canProveStar)) yield [specifier, member, ...rest];
      if (clause && ts.isNamespaceExport(clause) && matches(clause.name.text) && specifier) yield [specifier, ...rest];
      if (clause && ts.isNamedExports(clause)) for (const item of clause.elements) {
        if (item.isTypeOnly || !matches(item.name.text)) continue;
        const local = item.propertyName ?? item.name;
        if (specifier) yield [specifier, local.text, ...rest];
        else if (ts.isIdentifier(local)) yield* localReferences(local);
      }
    } else if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression) && mode === "possible") {
      yield* commonJsReferences(statement.expression, bindings, members);
    } else if (ts.isVariableStatement(statement) && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      for (const declaration of statement.declarationList.declarations) {
        if (mode === "const" && !isConstDeclaration(declaration)) continue;
        if (ts.isIdentifier(declaration.name) && matches(declaration.name.text)) yield* localReferences(declaration.name);
        if (ts.isObjectBindingPattern(declaration.name)) for (const element of declaration.name.elements) {
          if (ts.isIdentifier(element.name) && matches(element.name.text)) yield* localReferences(element.name);
        }
      }
    }
  }
}

function moduleOrigins(files: ReadonlySet<string>, inspect: (file: string) => InspectedModule) {
  return function* follow(from: string, reference: string[], mode: "possible" | "const", seen = new Set<string>()): Generator<string[]> {
    yield reference;
    const [specifier, imported, ...rest] = reference;
    const file = specifier && resolveReference(from, specifier, files);
    if (!file) return;
    const members = [imported === defaultImport ? "default" : imported ?? "default", ...rest];
    const key = JSON.stringify([file, members[0]]);
    if (seen.has(key)) return;
    const chain = new Set(seen).add(key);
    for (const exported of exportedReferences(inspect(file), members, mode)) yield* follow(file, exported, mode, chain);
  };
}

const databaseFactoryFile = "src/db/client.ts";
const databaseFactory = "createDatabasePool";
const pgConstructors = ["Pool", "Client"];

function databaseTarget(files: ReadonlySet<string>, origins: ReturnType<typeof moduleOrigins>) {
  return (from: string, reference: string[], followExports: boolean, constructing = false): boolean => {
    const isTarget = ([specifier, imported, ...rest]: string[]) => {
      // A resolved pg origin is checked for calls too. For an unknown object
      // member, only construction can invoke a pg class.
      if (specifier === unresolvedExportMember) return followExports && constructing;
      if (specifier === "pg") {
        const constructor = imported === defaultImport || imported === "default" ? rest[0] : imported;
        return constructor !== undefined && (followExports || imported !== "default") && (followExports || rest.length === (constructor === imported ? 0 : 1))
          && (pgConstructors.includes(constructor) || (followExports && constructor === "*"));
      }
      return !!specifier && imported === databaseFactory && !rest.length && resolveReference(from, specifier, files) === databaseFactoryFile;
    };
    return followExports ? [...origins(from, reference, "possible")].some(isTarget) : isTarget(reference);
  };
}

// Synthetic roots are used only for static path resolution.
const privateTmp = "/\0serial-tmp";
const repositoryRoot = "/\0repo";
const unknownPath = "\0unknown";
const privateRoots = new Map([["TMPDIR", privateTmp], ["BACKUP_DIRECTORY", `${privateTmp}/backups`]]);
const sharedReportsPath = /^(?:\.\/)?reports(?:\/|$)/;
const sharedSupportPath = /^(?:\/tmp\/|\/backups(?:\/|$)|(?:\.\/)?reports\/)/;
const sharedMemoryWrite = "shared tmpfs /dev/shm write";
const n9Variable = "SCOPESIGMA_N9_TMPFS";
const n9File = "src/application/backup-download.integration.test.ts";
const filesystem = /^(?:node:)?fs(?:\/promises)?$/;
const pathModule = /^(?:node:)?path(?:\/(?:posix|win32))?$/;
const osModule = /^(?:node:)?os$/;

function composedText(value: ts.Expression, evaluate: (part: ts.Expression) => string | undefined, unknown?: string): string | undefined {
  if (ts.isStringLiteralLike(value)) return value.text;
  if (ts.isTemplateExpression(value)) {
    let text = value.head.text;
    for (const span of value.templateSpans) {
      const part = evaluate(span.expression) ?? unknown;
      if (part === undefined) return;
      text += part + span.literal.text;
    }
    return text;
  }
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = evaluate(value.left) ?? unknown;
    const right = evaluate(value.right) ?? unknown;
    if (left !== undefined && right !== undefined) return left + right;
  }
}

/** Resolve simple exported bindings for hazard detection only. */
function* exportedPathValues(module: InspectedModule, imported: string): Generator<ts.Expression | string[]> {
  for (const statement of module.tree.statements) {
    if (ts.isVariableStatement(statement) && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === imported && declaration.initializer) yield declaration.name;
      }
    }
    if (imported === "default" && ts.isExportAssignment(statement)) yield statement.expression;
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue;
    const specifier = statement.moduleSpecifier;
    if (!statement.exportClause && specifier && ts.isStringLiteral(specifier) && imported !== "default") yield [specifier.text, imported];
    if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const entry of statement.exportClause.elements) {
        if (entry.isTypeOnly || entry.name.text !== imported) continue;
        const local = entry.propertyName ?? entry.name;
        if (specifier && ts.isStringLiteral(specifier)) yield [specifier.text, local.text];
        else if (ts.isIdentifier(local)) yield local;
      }
    }
  }
}

function pathInspector({ tree, bindings }: InspectedModule, environmentKey: (expression: ts.Expression) => string | undefined,
  loadModule?: (from: string, specifier: string) => InspectedModule | undefined) {
  const { declaration, isGlobal, resolveAlias } = bindings;
  const stablePathMember = moduleBindings(bindings, /^(?:node:)?path(?:\/posix)?$/, ["join", "resolve"], "posix", "const");
  const osMember = moduleBindings(bindings, osModule, ["tmpdir"], undefined, "const");
  const mkdtempSync = moduleBindings(bindings, /^(?:node:)?fs$/, ["mkdtempSync"], undefined, "const");
  const mkdtempPromise = moduleBindings(bindings, /^(?:node:)?fs\/promises$/, ["mkdtemp"], undefined, "const");
  const fsPromisesMkdtemp = (expression: ts.Expression) => {
    const reference = moduleReferences(expression, bindings, "const").next().value;
    if (!reference) return false;
    const [specifier, ...members] = reference;
    if (members[0] === defaultImport) members.shift();
    return /^(?:node:)?fs$/.test(specifier ?? "") && members.join(".") === "promises.mkdtemp";
  };
  const urlConstructor = moduleBindings(bindings, /^(?:node:)?url$/, ["URL"], undefined, "const");
  const constructsUrl = (value: ts.Expression): value is ts.NewExpression => ts.isNewExpression(value)
    && (isGlobal(resolveAlias(value.expression), "URL") || urlConstructor(value.expression) === "URL");
  const possibleMember = (expression: ts.Expression, modules: RegExp, members: readonly string[]) => {
    for (const [specifier, ...properties] of moduleReferences(expression, bindings, "possible")) {
      const member = properties.at(-1);
      if (modules.test(specifier ?? "") && member && (member === "*" || members.includes(member))) return member;
    }
  };
  const importedPath = (from: string, specifier: string, imported: string, ancestors: ReadonlySet<string>): string | undefined => {
    const dependency = loadModule?.(from, specifier);
    if (!dependency) return;
    const key = dependency.tree.fileName + ":" + imported;
    if (ancestors.has(key)) return;
    const chain = new Set(ancestors).add(key);
    for (const value of exportedPathValues(dependency, imported)) {
      const path = Array.isArray(value)
        ? importedPath(dependency.tree.fileName, value[0]!, value[1]!, chain)
        : pathInspector(dependency, () => undefined, loadModule).knownPath(value, new Set(), chain);
      // Imported values never establish a private path. If a re-export chain
      // produces competing candidates, retain a detected absolute hazard.
      if (path && posix.isAbsolute(path) && !path.startsWith(privateTmp)) return path;
    }
  };
  const knownPath = (expression: ts.Expression, ancestors = new Set<ts.Expression>(),
    imports: ReadonlySet<string> = new Set(), allowComposedPrivate = true): string | undefined => {
    const value = resolveAlias(expression);
    if (ancestors.has(value)) return;
    const chain = new Set(ancestors).add(value);
    const evaluate = (part: ts.Expression) => knownPath(part, chain, imports, allowComposedPrivate);
    const privateTempDirectory = (call: ts.CallExpression) => {
      const prefix = allowComposedPrivate && !imports.size && call.arguments.length === 1 && evaluate(call.arguments[0]!);
      if (prefix && !prefix.includes(unknownPath) && posix.normalize(prefix).startsWith(`${privateTmp}/`)) {
        return prefix + "-unique";
      }
    };
    const text = composedText(value, evaluate, unknownPath);
    if (text !== undefined) {
      if (text.includes(privateTmp) && !(allowComposedPrivate && ts.isTemplateExpression(value)
        && !value.head.text && text.startsWith(privateTmp) && text.indexOf(privateTmp, privateTmp.length) === -1)) {
        return text.replaceAll(privateTmp, unknownPath);
      }
      return text;
    }
    const env = environmentKey(value);
    if (env) return privateRoots.get(env);
    if (ts.isIdentifier(value)) {
      if (isGlobal(value, "__dirname")) return posix.join(repositoryRoot, posix.dirname(tree.fileName));
      const binding = declaration(value);
      if (binding && ts.isVariableDeclaration(binding)) {
        const initializer = binding.initializer;
        if (isConstDeclaration(binding)) return;
        const values = [...bindings.assignedValues(value), ...(initializer ? [initializer] : [])].map(evaluate);
        const sharedMemory = values.find(path => path !== undefined && writesSharedMemory(path));
        if (sharedMemory) return sharedMemory;
        // A mutable binding can reveal a hazard, but cannot establish privacy
        // or a harmless relative destination.
        const absolute = values.find(path => path !== undefined && posix.isAbsolute(path) && !path.startsWith(privateTmp));
        return absolute ?? unknownPath;
      }
    }
    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
      const target = value.expression;
      if (ts.isMetaProperty(target) && target.keywordToken === ts.SyntaxKind.ImportKeyword
        && accessedMember(value) === "dirname") return posix.join(repositoryRoot, posix.dirname(tree.fileName));
    }
    if (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
      for (const [specifier, imported, member, ...rest] of moduleReferences(value, bindings, "const")) {
        if (!specifier || rest.length) continue;
        const name = imported === defaultImport ? member === undefined ? "default" : undefined : member === undefined ? imported : undefined;
        if (name) {
          const path = importedPath(tree.fileName, specifier, name, imports);
          if (path) return path;
        }
      }
    }
    if (constructsUrl(value)) {
      const [input, base] = value.arguments ?? [];
      const pathname = input && evaluate(input);
      const baseValue = base && resolveAlias(base);
      const moduleUrl = baseValue && (ts.isPropertyAccessExpression(baseValue) || ts.isElementAccessExpression(baseValue))
        && ts.isMetaProperty(baseValue.expression) && baseValue.expression.keywordToken === ts.SyntaxKind.ImportKeyword
        && accessedMember(baseValue) === "url";
      const origin = moduleUrl ? pathToFileURL(posix.join(repositoryRoot, tree.fileName)).href : base && evaluate(base);
      if (pathname !== undefined && (value.arguments?.length === 1 || (value.arguments?.length === 2 && origin !== undefined))
        && [pathname, origin].every(part => !part?.includes("\0"))) {
        try { return fileURLToPath(new URL(pathname, origin)); } catch { return unknownPath; }
      }
      return unknownPath;
    }
    if (ts.isAwaitExpression(value)) {
      const call = resolveAlias(value.expression);
      if (ts.isCallExpression(call) && (mkdtempPromise(call.expression) || fsPromisesMkdtemp(call.expression))) {
        return privateTempDirectory(call);
      }
      if (ts.isCallExpression(call) && mkdtempSync(call.expression)) return privateTempDirectory(call);
      return;
    }
    if (!ts.isCallExpression(value)) return;
    if (ts.isPropertyAccessExpression(value.expression) && value.expression.name.text === "cwd"
      && isGlobal(value.expression.expression, "process")) return repositoryRoot;
    if (osMember(value.expression) === "tmpdir") return privateTmp;
    if (possibleMember(value.expression, osModule, ["tmpdir"])) return unknownPath;
    if (mkdtempSync(value.expression)) return privateTempDirectory(value);
    const operation = stablePathMember(value.expression);
    const possible = operation ?? possibleMember(value.expression, pathModule, ["join", "resolve"]);
    if (!possible) return;
    if (possible === "*") return unknownPath;
    const segments = value.arguments.map((argument, index) =>
      // Broader path detection must not prove a private suffix that overrides
      // an earlier shared root in resolve().
      knownPath(argument, chain, imports, allowComposedPrivate && (possible !== "resolve" || index === 0)) ?? unknownPath);
    const target = possible === "join" ? posix.join(...segments) : posix.resolve(repositoryRoot, ...segments);
    // A possible operation can reveal a shared destination, but cannot
    // establish that its result stays private. Normalization must also keep
    // unknown inputs tainted even when ".." removes their placeholder.
    const unresolved = !operation || segments.some(part => part.includes(unknownPath));
    if (unresolved && !target.includes(unknownPath)) {
      return posix.isAbsolute(target) ? `${target}/${unknownPath}` : unknownPath;
    }
    return target;
  };
  return { knownPath, possibleMember, constructsUrl };
}

function reservedN9Environment({ tree, bindings }: InspectedModule, onRead: (node: ts.Node) => void) {
  if (tree.fileName === n9File || !/\bprocess\b/.test(tree.text)) return;
  const { resolveAlias, isGlobal } = bindings;
  const keyText = (expression: ts.Expression, seen: ReadonlySet<ts.Expression> = new Set()): string | undefined => {
    const value = resolveAlias(expression);
    if (seen.has(value)) return;
    return composedText(value, part => keyText(part, new Set(seen).add(value)));
  };
  const keyOf = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression) =>
    ts.isPropertyAccessExpression(node) ? node.name.text : keyText(node.argumentExpression);
  const bindingKey = (element: ts.BindingElement) => {
    const key = element.propertyName ?? element.name;
    return ts.isComputedPropertyName(key) ? keyText(key.expression) : staticPropertyName(key);
  };
  const processModule = /^(?:node:)?process$/;
  const couldBe = (key: string | undefined, expected: string) => key === undefined || key === "*" || key === expected;
  type Origin = "process" | "env";
  const origin = (expression: ts.Expression, seen = new Set<ts.Expression>()): Origin | undefined => {
    const value = resolveAlias(expression, "all");
    if (seen.has(value)) return;
    const chain = new Set(seen).add(value);
    if (isGlobal(value, "process")) return "process";
    if ((ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value))
      && couldBe(keyOf(value), "env") && origin(value.expression, chain) === "process") return "env";
    if (ts.isIdentifier(value)) {
      const declaration = bindings.declaration(value);
      if (declaration && ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent)) {
        const owner = declaration.parent.parent;
        if (ts.isVariableDeclaration(owner) && owner.initializer && couldBe(bindingKey(declaration), "env")
          && origin(owner.initializer, chain) === "process") return "env";
      }
    }
    for (const [specifier, ...members] of moduleReferences(value, bindings, "possible")) {
      if (!processModule.test(specifier ?? "")) continue;
      if (members[0] === defaultImport) members.shift();
      if (!members.length) return "process";
      if (members.length === 1 && couldBe(members[0], "env")) return "env";
    }
  };
  const inspectPattern = (pattern: ts.ObjectBindingPattern, source: Origin) => {
    for (const element of pattern.elements) {
      const key = bindingKey(element);
      if (source === "env" && (element.dotDotDotToken || couldBe(key, n9Variable))) onRead(element);
      if (source === "process" && couldBe(key, "env") && ts.isObjectBindingPattern(element.name)) {
        inspectPattern(element.name, "env");
      }
    }
  };
  // Strip syntax TypeScript erases (parentheses, `as`, `satisfies`, `!`, `<T>x`) and assignment defaults.
  const assignmentTarget = (expression: ts.Expression): ts.Expression => {
    let current = expression;
    for (;;) {
      if (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)
        || ts.isNonNullExpression(current) || ts.isTypeAssertionExpression(current)) current = current.expression;
      else if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.EqualsToken) current = current.left;
      else return current;
    }
  };
  const inspectAssignmentPattern = (pattern: ts.ObjectLiteralExpression, source: Origin) => {
    for (const property of pattern.properties) {
      if (ts.isSpreadAssignment(property)) {
        if (source === "env") onRead(property);
        continue;
      }
      const key = property.name ? staticPropertyName(property.name) : undefined;
      if (source === "env" && couldBe(key, n9Variable)) onRead(property);
      if (source === "process" && couldBe(key, "env") && ts.isPropertyAssignment(property)) {
        // A default (`env: { … } = {}`) wraps the nested pattern in an assignment expression.
        const target = assignmentTarget(property.initializer);
        if (ts.isObjectLiteralExpression(target)) inspectAssignmentPattern(target, "env");
      }
    }
  };
  const visit = (node: ts.Node) => {
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && couldBe(keyOf(node), n9Variable)
      && !ts.isDeleteExpression(node.parent) && origin(node.expression) === "env") onRead(node);
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name)) {
      const source = origin(node.initializer);
      if (source) inspectPattern(node.name, source);
    }
    // Assignment destructuring: ({ env: { SCOPESIGMA_N9_TMPFS: mount } } = process).
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = assignmentTarget(node.left);
      const source = ts.isObjectLiteralExpression(target) ? origin(node.right) : undefined;
      if (source && ts.isObjectLiteralExpression(target)) inspectAssignmentPattern(target, source);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
}

function writesSharedMemory(target: string) {
  const normalized = posix.normalize(target);
  return normalized === "/dev/shm" || normalized.startsWith("/dev/shm/")
    || (target.includes(unknownPath) && target.startsWith("/dev/shm/"));
}

const postgresUrl = /\bpostgres(?:ql)?:\/\/[^\s"'\x60<>]*/gi;
const clusterUrls: ReadonlySet<string> = new Set(clusterUrlKeys);

// Pin each reviewed statement together with its enclosing fixture scope. Copies
// outside that scope and duplicates inside it require a fresh isolation review.
// SHA-256 input is the scope, a newline, and the statement's getText() output.
const reviewedFixtureDigests = new Map([
  ["gate-wrapper/src/verification/gate-wrapper.test.ts", new Set([
    "867dfc5c7953d1a5cfb7e8225cfe871b97cffef0e4b6ebfb552187756222aff3", // Bash in the fixture-only PATH.
    "521ceb31e6cdb857d7b34436d62bd1072661b7c6fa534a9cb88f71259805a329", // dirname in the fixture-only PATH.
  ])],
  ["integrity-audit-guards/src/application/integrity-audit-guards.integration.test.ts", new Set([
    "373ae373a7ee808b9b95b5e8246e84908607c5835919a69192df08b4c10e5f5e", // Pure URL builder test.
  ])],
  ["integrity-audit/src/application/recalculation-parity.integration.test.ts", new Set([
    "d178c08d1497f4a9fb339cd0bc9c430ad204e2a93b82aa04471ac61c0945c1db", // CLI refusal uses loopback port 1.
  ])],
  ["restore-drill/src/verification/restore-drill.test.ts", new Set([
    "95cd0401fd54be5952d2c14bdb0a28e1c62e6fca5de160f25b07d71eb5389893", // Fake Compose environment.
    "e5afe395840d7bd1d5c7da9a68dbc3af13677dcecdc7c6db9fabfef45e57047c", // Docker stub, including a bad restore receipt.
    "52b1e5e50c8a876e723edca89800b3c393b663e0c2b1f318bcf6e3decb243943", // mkdtemp on a second device.
    "9a03567beaf3d6311c146877f350c43081e33fcbd674834f7159d4ed3c526aeb", // Refused host, query and fragment.
    "8fa7717aae062fe223d9172404602bbf061265ec340ac3b78807e085a552a727", // Refused admin/app role equality.
  ])],
]);

function fixtureScope(statement: ts.Statement): string | undefined {
  const parent = statement.parent;
  if (ts.isSourceFile(parent)) return "module";
  if (!ts.isBlock(parent)) return;
  const owner = parent.parent;
  if (ts.isFunctionDeclaration(owner) && owner.name && ts.isSourceFile(owner.parent)) return `function ${owner.name.text}`;
  if (ts.isArrowFunction(owner) && ts.isCallExpression(owner.parent)) {
    const call = owner.parent;
    const title = call.arguments[0];
    if (ts.isExpressionStatement(call.parent) && ts.isSourceFile(call.parent.parent)
      && call.arguments.includes(owner) && title && ts.isStringLiteralLike(title)) return `${call.expression.getText()} ${title.text}`;
  }
}

function reviewedFixtureNodes(tree: ts.SourceFile, group: string): (node: ts.Node) => boolean {
  const digests = reviewedFixtureDigests.get(`${group}/${tree.fileName}`);
  if (!digests) return () => false;
  const matches = new Map<string, ts.Statement | undefined>();
  const visit = (node: ts.Node) => {
    if (ts.isExpressionStatement(node) || ts.isVariableStatement(node)) {
      const scope = fixtureScope(node);
      if (scope !== undefined) {
        const digest = fixtureFileDigest(`${scope}\n${node.getText(tree)}`);
        if (digests.has(digest)) matches.set(digest, matches.has(digest) ? undefined : node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  const reviewed = new Set<ts.Node | undefined>(matches.values());
  return node => {
    for (let ancestor: ts.Node | undefined = node; ancestor; ancestor = ancestor.parent) {
      if (reviewed.has(ancestor)) return true;
    }
    return false;
  };
}

const deployProcessGroups = ["deploy-scripts", "deploy-entra", "deploy-cutover"] as const;

// These fixtures validate or emit text without calling the database.
// Pin the individual literal and its position, independently of file provenance.
const reviewedReleaseLiterals = new Map<string, ReadonlySet<string>>([
  ["deploy-cutover/src/verification/deploy-cutover.test.ts", new Set([
    "f12e2814f0337182d9de349c7e7f16b022689d09acd3491f56e5ccfcfd5c994e", // invalid destination read by fake Compose
    "ef5aac73b0a5f2fd28d8005876c25d4335f697a8946cb4140c612ed6cd15bcdb", // synthetic loopback destination read by fake Compose
    "914d4df5bd675b9bdb75f40692968baa578fa41ecca2de72f2b8070069a28633", // foreign volume name in the synthetic override
  ])],
  ["release-update/scripts/release/update-support.mjs", new Set([
    "8949be5a7fec0beedb19a17a1da6cdf985ac4feee8444dc26fe01d94f52e8e6a", // reviewed literal at line 98
    "232019ce4fd74abd44deccdecc2ed744964dc9fe2830a858f39793356b07a840", // reviewed literal at line 235
    "5fe869ea6667e98cbf586b6fa2fa69b3fb13bde78060691e81a79964fd5291e1", // reviewed literal at line 272
    "2f97714eef706f0f0cde9e3c7da987432a09a5e4b5666ec3afd8625add3b71b1", // reviewed literal at line 272
    "963685d20b0acc0e7baa32744661fc3443ad131123522015ff3c0ef95a1def1b", // reviewed literal at line 294
    "7e7d19a7ca2cf74e526d97a09b5f0fe45d82371bd61e5c687501609bc7e2ad7c", // reviewed literal at line 294
    "996815be454d30353305ecac157071eb837d6d2327a90e58b7375053d7cc928c", // reviewed literal at line 336
    "431825b0106fb40e71a201a7ab9e3aeba7c199707b24ad7b6fb294d0fc120091", // reviewed literal at line 336
  ])],
  ["release-update/tests/release/update-metadata.test.mjs", new Set([
    "025f61803d9b680d0037990c134d51f2fd09eb8ba16213eedd5a29de2d5134aa", // reviewed literal at line 97
    "afd8a4dffb5731b21070bff44043f54c0f2c59bceb4405e9393aa3446cf6768d", // reviewed literal at line 263
    "1da7469200a9a1d3e300ccd3a75791f9cea93aca3d4f9f5af5fb4b5dc793deb5", // reviewed literal at line 264
    "3afa97b0009eba5fba178236ebddb830dcd51de58fba437c971bede8192f3df5", // reviewed literal at line 270
    "a83a760ec36689665587303aeb357112f303aa0ed9ff27322251435ddc4d3b1c", // reviewed literal at line 270
    "f5a2d83e1cc55d4e788e9c2b9d0dae1be1c511dc27f0641eb62abc828139bf42", // reviewed literal at line 276
    "9b1771df973411828d6bdd49e164b101b4d68e5c43b29563d84fabee1e497ca9", // reviewed literal at line 276
    "3765c0a2c7833e1d522392f891bfd9ddc34151d369cb3ffb46de1d4b9003311a", // reviewed literal at line 287
    "d8489cad485490921f665fd21ac5c9f427b9165c5bc319efa07755ef39abbb01", // reviewed literal at line 288
    "b6e74dd6cddaa7a04e5430508d58b2334f6b22f71a719c55570059d8af04d941", // reviewed literal at line 288
    "6bc99f2716f163945ab84155014009b609dbc5540d50294c0ee85fb3c9252921", // reviewed literal at line 299
    "b37688325099894c863ec4c9aec3c826272ce16f1216c4ccbfe8f38f799d680b", // reviewed literal at line 301
    "65e4ce69d46c9b8138ac96a0d5412dc31c176c42295479841f530cf878c4a6e2", // reviewed literal at line 330
    "5cf345546686a8dff1abc0b5e8ef60b84afadb1f891162cb295730b9acdc45c1", // reviewed literal at line 330
    "678386e9bdf09bbecd369a18c54694432fc41c22bf736c33f8748d55bb39027e", // reviewed literal at line 337
    "8d398c52501dd1a01ec64ed83445c5b8c5539554cb4eddaef5ff32ea3432b01e", // reviewed literal at line 337
    "b47bca31021f804aa75e6aae0d98328336bba1d86d56650a0833b2a4a642e03f", // reviewed literal at line 338
  ])],
]);
const clusterSql = /\b(?:create|alter|drop)\s+(?:role|user|database|tablespace)\b|\balter\s+system\b|\bpg_(?:terminate|cancel)_backend\s*\(/gi;

function reviewedReleaseLiteralNodes(tree: ts.SourceFile, group: string): ReadonlySet<ts.Node> {
  const digests = reviewedReleaseLiterals.get(`${group}/${tree.fileName}`);
  const matches = new Map<string, ts.Node | undefined>();
  if (!digests) return new Set();
  const visit = (node: ts.Node) => {
    const literal = connectionLiteral(node);
    if (literal !== undefined && (new RegExp(clusterSql.source, "i").test(literal)
      || new RegExp(postgresUrl.source, "i").test(literal) || new RegExp(fixedDatabaseName.source).test(literal))) {
      let scope = node;
      while (!ts.isSourceFile(scope.parent)) scope = scope.parent;
      const start = scope.getStart();
      const digest = fixtureFileDigest(JSON.stringify([scope.getText(), node.getStart() - start, node.end - start]));
      if (digests.has(digest)) matches.set(digest, matches.has(digest) ? undefined : node);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return new Set([...matches.values()].filter(node => node !== undefined));
}

const urlInterpolation = "\0interpolation";

function connectionLiteral(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => urlInterpolation + span.literal.text).join("");
}

// Reviewed calls for URLs supplied by the serial runtime or guarded callers.
// Digests bind the enclosing declaration and exact call range to the resolved
// URL supplier declarations. Duplicate matches lose review.
const reviewedConnections = new Map<string, ReadonlySet<string>>([
  ["src/db/client.ts", new Set([
    "bc157aab7ed247b4fbc83c0d4a1a8f0c9eb6442b1ac6de94b4958505c74472c8", // createDatabasePool forwards the checked options
    "8a10a28835bde99638e6985824259121cac45970f76b0ade2a4564d9d6aed4f4", // getDatabasePool
  ])],
  ["src/application/admin-purge-service.ts", new Set([
    "a7cf9f4030cfe858fbcbbc16d530a3a0281cae63159d29d616e1bc3841494829", // getPurgePool
  ])],
  ["src/application/diagnostics/store.ts", new Set([
    "6f0fcd98802aa99ebdb14da24fe103d68834e646550d2155e4742d164f5d629a", // getDiagnosticPool
    "df6e24e6fe4bdb2ed705c8d488902f338fcf04c4159046c7179e64e888f9596a", // getDiagnosticMaintenancePool
    "f485313836e2cdb1e48f5fdcf7018913463d952ba284b8b763e37d2d0d0b1cda", // getDiagnosticProbePool
  ])],
  ["integrity-audit-guards/scripts/ops/integrity-audit.ts", new Set([
    "939fd98f647c0216560c24d16dab0bdb04e46bfbd23528a77e2f8122680f24bc", // CLI entry point
  ])],
  ["write-protocol/src/application/write-protocol.integration.test.ts", new Set([
    "345b320a0b2cc406ed4e9bf7c86d3e2fe65cd7dd2dddc228adcb5c356240addc", // purge versus concurrent writer
  ])],
  // The recovery reviews bind each call to the imported recoveryClientConfig
  // declaration and its module bytes, including the URL validator.
  ["write-protocol/scripts/ops/application-role.ts", new Set([
    "da42c1e615871cb0eb552d958d24875ea1f1ce995b1ae506e15c5527c07a9d9b", // provisionApplicationRole admin
    "7eee956ecc00e3310e6c0cbd060a5411581a62255715f09c429b5a2232c38e9c", // provisionApplicationRole login probe
    "ed507417334d4804430f0f819997b326aa2415691153ba43d1b227b3818c7c28", // provisionPurgeRole admin
    "d6177244f78918841e69fa7c48ab1c443eb9914c6ec9f15f5fdea2e32b56a196", // provisionPurgeRole login probe
  ])],
  ["write-protocol/scripts/ops/database-recovery.ts", new Set([
    "75f9c13a1d671ac7ecb796224ff77584df0ad9b9c07c371e0081f54c07473a58", // connectedClient
  ])],
  ["write-protocol/scripts/ops/database-support.ts", new Set([
    "74527e18304921e3e98857c9fe7f96ba26cb5950a1720dc88873e7cc07712e4b", // recreateVerificationDatabase
    "6b1e0b790b36c7d6bfd434db3b3fa8c4463d39b43d75dc69448a1994e96217ea", // migrateDatabase
    "8c2e2b055bbcab14227dad21ef0635c1564c5852cf757df1f0280876ea9c6921", // verifyCurrentSchema
  ])],
]);

function connectionDigest(node: ts.NewExpression | ts.CallExpression,
  bindings: StaticBindings, files: ReadonlySet<string>, inspect: (file: string) => InspectedModule): string | undefined {
  let declaration: ts.Node | undefined;
  const scopes: string[] = [];
  for (let ancestor: ts.Node = node; !ts.isSourceFile(ancestor); ancestor = ancestor.parent) {
    if (ts.isFunctionLike(ancestor)) {
      const parent = ancestor.parent;
      const label = ts.isCallExpression(parent) && parent.arguments.includes(ancestor as ts.Expression) ? parent.arguments[0] : undefined;
      if (ancestor.name) scopes.unshift(ancestor.name.getText());
      else if (label && ts.isStringLiteralLike(label)) scopes.unshift(label.text);
      else return;
      declaration ??= ancestor;
    }
    if (ts.isSourceFile(ancestor.parent)) declaration ??= ancestor;
  }
  if (declaration) {
    const start = declaration.getStart();
    const argument = node.arguments?.[0];
    if (!argument) return;
    const supplier = bindings.resolveAlias(argument);
    const connection = ts.isObjectLiteralExpression(supplier) ? supplier.properties.find(property =>
      property.name && staticPropertyName(property.name) === "connectionString") : undefined;
    const value = connection && ts.isPropertyAssignment(connection) ? connection.initializer
      : connection && ts.isShorthandPropertyAssignment(connection) ? connection.name : argument;
    const declarations: string[] = [];
    const supplierModules = new Set<string>();
    const visited = new Set<ts.Node>();
    const collect = (value: ts.Node) => {
      if (ts.isIdentifier(value)) {
        const binding = bindings.declaration(value);
        if (binding && !visited.has(binding)) {
          visited.add(binding);
          const owner = ts.isBindingElement(binding) && ts.isObjectBindingPattern(binding.parent)
            ? binding.parent.parent : binding;
          declarations.push(owner.getText());
          if (ts.isVariableDeclaration(owner) && owner.initializer) collect(owner.initializer);
          if (ts.isImportSpecifier(binding)) {
            const specifier = binding.parent.parent.parent.moduleSpecifier;
            const imported = (binding.propertyName ?? binding.name).text;
            const file = ts.isStringLiteral(specifier) && resolveReference(node.getSourceFile().fileName, specifier.text, files);
            const functionDeclaration = file && inspect(file).tree.statements.find(statement =>
              ts.isFunctionDeclaration(statement) && statement.name?.text === imported
              && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword));
            if (functionDeclaration) {
              // The supplier can change through its local schema or another local
              // dependency without changing the exported function itself.
              declarations.push(file + "\n" + functionDeclaration.getText());
              supplierModules.add(file);
            }
          }
        }
      }
      ts.forEachChild(value, collect);
    };
    collect(value);
    if (supplier !== argument) collect(argument);
    const original = fixtureFileDigest(`${scopes.join("\n")}\n${declaration.getText()}\n${node.getStart() - start}:${node.end - start}`);
    const previous = fixtureFileDigest(JSON.stringify([original, declarations]));
    const digest = supplierModules.size ? fixtureFileDigest(JSON.stringify([previous, [...supplierModules].map(file => [file, inspect(file).tree.text])])) : previous;
    return digest;
  }
}

function reviewedConnectionCalls(tree: ts.SourceFile, group: string, bindings: StaticBindings,
  files: ReadonlySet<string>, inspect: (file: string) => InspectedModule): ReadonlySet<ts.Node> {
  const configured = reviewedConnections.get(tree.fileName);
  const forwarded = reviewedConnections.get(`${group}/${tree.fileName}`);
  const matches = new Map<string, ts.Node | undefined>();
  if (configured || forwarded) {
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const digest = connectionDigest(node, bindings, files, inspect);
        if (digest && (configured?.has(digest) || forwarded?.has(digest))) {
          matches.set(digest, matches.has(digest) ? undefined : node);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  return new Set([...matches.values()].filter(node => node !== undefined));
}

function serialDatabaseProblems(
  tree: ts.SourceFile,
  group: string,
  resource: string,
  support: boolean,
  bindings: StaticBindings,
  environmentKey: (expression: ts.Expression) => string | undefined,
  reviewedFixture: (node: ts.Node) => boolean,
  isDatabaseTarget: ReturnType<typeof databaseTarget>,
  reviewedCalls: ReadonlySet<ts.Node>,
  say: (message: string) => void,
): void {
  const { resolveAlias } = bindings;
  const refuse = (node: ts.Node, reason: string) => {
    const { line } = tree.getLineAndCharacterOfPosition(node.getStart(tree));
    say(`${reason} at line ${line + 1}`);
  };
  const host = serialGroupHost(group);
  const ownDatabaseNames = new Set<ts.Expression>();
  const aliasedOptions = new Set<ts.Expression>();
  const reviewedOptionUses = new Set<ts.Expression>();
  const literals: ts.Node[] = [];
  const isolatedConnectionString = (expression: ts.Expression) => {
    const value = resolveAlias(expression);
    if (ts.isStringLiteralLike(value)) return !!verificationDatabaseEndpoint(value.text, host);
    const key = environmentKey(value);
    return key !== undefined && clusterUrls.has(key);
  };
  const checkConnection = (node: ts.CallExpression | ts.NewExpression) => {
    const constructor = resolveAlias(node.expression);
    const declaration = ts.isIdentifier(constructor) ? bindings.declaration(constructor) : undefined;
    const localFactory = tree.fileName === databaseFactoryFile && declaration && ts.isFunctionDeclaration(declaration)
      && declaration.name?.text === databaseFactory && declaration.parent === tree;
    const stable = localFactory || [...moduleReferences(constructor, bindings, "connection")].some(reference => isDatabaseTarget(tree.fileName, reference, false));
    if (!stable) {
      for (const reference of moduleReferences(node.expression, bindings, "possible")) {
        if (isDatabaseTarget(tree.fileName, reference, true, ts.isNewExpression(node))) return refuse(node, "unverified database connection");
      }
      return;
    }
    const supplied = node.arguments?.[0];
    const options = supplied && resolveAlias(supplied);
    let safe = false;
    if (options && ts.isObjectLiteralExpression(options)) {
      const properties = new Map<string, ts.Expression>();
      for (const property of options.properties) {
        if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return refuse(node, "unverified database connection");
        const key = staticPropertyName(property.name);
        if (key === undefined || key === "__proto__") return refuse(node, "unverified database connection");
        properties.set(key, ts.isPropertyAssignment(property) ? property.initializer : property.name);
      }
      const explicitHost = properties.get("host");
      const connectionString = properties.get("connectionString");
      const target = explicitHost && resolveAlias(explicitHost);
      const ownHost = target && ts.isStringLiteralLike(target) && target.text === host;
      safe = (!explicitHost || !!ownHost)
        && (connectionString ? isolatedConnectionString(connectionString) || reviewedCalls.has(node) : !!ownHost);
      const database = properties.get("database");
      if (safe && database) ownDatabaseNames.add(resolveAlias(database));
      if (supplied && options !== supplied) {
        aliasedOptions.add(options);
        reviewedOptionUses.add(supplied);
      }
    } else {
      safe = reviewedCalls.has(node);
    }
    if (!safe) refuse(node, "fixed database connection");
  };
  const visit = (node: ts.Node) => {
    if (resource === "cluster" && (ts.isCallExpression(node) || ts.isNewExpression(node))) checkConnection(node);
    if (support && (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))) literals.push(node);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  // A const binding keeps the same object, which may still be mutated. Accept
  // only local const aliases and uses as the inspected connection argument.
  if (aliasedOptions.size) {
    const inspectOptionUses = (node: ts.Node) => {
      if (ts.isIdentifier(node) && aliasedOptions.has(resolveAlias(node))) {
        let use: ts.Expression = node;
        while (wrapsExpression(use.parent)) use = use.parent;
        const parent = use.parent;
        const statement = ts.isVariableDeclaration(parent) ? parent.parent.parent : undefined;
        const exported = statement && ts.isVariableStatement(statement)
          && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
        const localAlias = isConstDeclaration(parent) && ts.isIdentifier(parent.name) && !exported;
        if (!localAlias && !reviewedOptionUses.has(use)) refuse(node, "unverified database connection");
      }
      ts.forEachChild(node, inspectOptionUses);
    };
    inspectOptionUses(tree);
  }
  for (const node of literals) {
    if (reviewedFixture(node)) continue;
    const text = connectionLiteral(node)!;
    const urls = [...text.matchAll(postgresUrl)];
    const names = [...text.matchAll(fixedDatabaseName)].filter(name => !urls.some(url =>
      name.index >= url.index && name.index < url.index + url[0].length));
    if (urls.some(url => !(resource === "cluster" && !url[0].includes(urlInterpolation) && verificationDatabaseEndpoint(url[0], host)))
      || (names.length && !ownDatabaseNames.has(node as ts.Expression))) {
      const { line } = tree.getLineAndCharacterOfPosition(node.getStart(tree));
      say(`fixed database connection literal at line ${line + 1}`);
    }
  }
}

// Reviewed runtime destinations from existing synthetic fixtures. The digest
// includes the source and the exact unresolved argument ranges. Known shared
// destinations and the other serial checks are always evaluated independently.
const reviewedDynamicWrites = new Map<string, string>([
  // The gate wrapper writes within per-case temporary checkouts and their stub tool directories.
  ["gate-wrapper/src/verification/gate-wrapper.test.ts", "45492cf6d915e83906c250ff09b41320ae2e3309bdb3513e8a1c115233130ca9"],
  // Group-local synthetic checkouts, evidence and tools. These reviews also pin
  // the source of the test files that call the shared fixture helpers.
  ...deployProcessGroups.map(group => [`${group}/src/verification/deploy-scripts-fixture.ts`, "9704c0651623c2c9b59e2af1fdc5c604a283c07a2c6dd21537121ca850bc6093"] as const),
  ["deploy-scripts/src/verification/deploy-scripts.test.ts", "7fc8881107b65cbde46906749fb719d9e23e0acdf004ac0da57bd22c941f8dcd"],
  ["deploy-entra/src/verification/deploy-entra.test.ts", "920fd2b579e82c396916b3ad77e4c968a92148e2c5d7b23f0c570f2de67e491a"],
  ["deploy-cutover/src/verification/deploy-cutover.test.ts", "9709205a09e66dcafc2fb6f7a13a063d574c23eaba12f7015e08f1edd61ec718"],
  // report path selected by the guarded CLI invocation.
  ["integrity-audit/scripts/ops/recalculation-parity.ts", "249087ce3597508b02914b36dee5f3493308ff8ac520976262aa033fb29a3ccf"],
  // per-case parity directory and reports.
  ["integrity-audit/src/application/recalculation-parity.integration.test.ts", "9e2e2b0a4c272e36417040eb8dbce278c755a2dfa5c48e27875a1954112fac5e"],
  // staging, backup, history, and atomic metadata writes.
  ["release-update/scripts/release/update-support.mjs", "0dcf2ae738c3d7519e64d235b4ca48180813ed37f68fdc5d0f7ca53ce08bde5b"],
  // synthetic bundle and destination trees.
  ["release-update/tests/release/update-e2e-fixture.test.mjs", "c43b41d4c95521b0ad76bfcc0bf0e14b50e7d6eb1b841a1985e92910eea6574c"],
  // synthetic bundle, installation, and update trees.
  ["release-update/tests/release/update-metadata.test.mjs", "4f1e5f32bb0162a0db12bf17928bf4589459ab6cbe893f19122de18bd9c8f716"],
  // synthetic backups, commands, and off-device fixture children.
  ["restore-drill/src/verification/restore-drill.test.ts", "5a1c29edfd3e6503aadd924690df17ba702d801bff03eaeb4a84c151afaaa236"],
  // Synthetic worktrees, evidence, and tool symlinks, including worktree permission and evidence mtime tests.
  ["task-cleanup/src/verification/task-cleanup.test.ts", "a1abb81f3ba0e4f9ef6b9a3aedddf2da330f4e2df13dc85e84d42194c85f4c29"],
  // capture directories and dump/metadata artifacts.
  ["write-protocol/scripts/ops/database-recovery.ts", "a211d17c149fa871cf4391d26b5ccb2f68f2c40f772dd1d07b29448aeddf99b3"],
]);

const otherFilesystemApis = new Set([
  ...directoryApis,
  "access", "accessSync", "close", "closeSync", "createReadStream", "exists", "existsSync", "fstat", "fstatSync",
  "fsync", "fsyncSync", "lstat", "lstatSync", "read", "readSync", "readFile", "readFileSync", "readlink", "readlinkSync",
  "realpath", "realpathSync", "realpathSync.native", "realpath.native", "stat", "statSync", "statfs", "statfsSync", "write", "writeSync",
]);

/** Inspect bindings/member access rather than matching unrelated words or aliases. */
function codeEffects(module: InspectedModule, support: boolean, loadModule: NonNullable<Parameters<typeof pathInspector>[2]>,
  origins: ReturnType<typeof moduleOrigins>, scanWrites: boolean, serial?: { group: string; resource: string; reviewedLiterals: ReadonlySet<ts.Node>; isDatabaseTarget: ReturnType<typeof databaseTarget>; reviewedCalls: ReadonlySet<ts.Node> }): Set<string> {
  const { tree, bindings } = module;
  const source = tree.text;
  const { declaration, isGlobal, resolveAlias } = bindings;
  const effects = new Set<string>(), namespaces = new Set(["fs"]);
  const unresolvedWrites: ts.Expression[] = [];
  reservedN9Environment(module, node => {
    const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    effects.add(`reserved environment ${n9Variable} at line ${line}`);
  });
  const environmentBindings = new Map<ts.BindingName, string>();
  if (support || serial) visitEnvironmentKeys(tree, (key, local) => {
    if (local) environmentBindings.set(local, key);
    if (support && !serial && key === "BACKUP_DIRECTORY") effects.add("shared filesystem path");
    if (serial && sharedDatabaseCredential.test(key)
      && (serial.resource !== "cluster" || !clusterDatabaseKeys.has(key))) effects.add(`shared database environment ${key}`);
    if (!serial && !rewrittenUrls.has(key) && sharedDatabaseCredential.test(key)) effects.add("shared database environment");
  });
  const environmentKey = (value: ts.Expression) => {
    if (ts.isIdentifier(value)) {
      const binding = declaration(value);
      if (!binding || !ts.isBindingElement(binding)) return;
      const key = environmentBindings.get(binding.name);
      const env = key && objectBinding(binding)?.initializer;
      if (env && ts.isPropertyAccessExpression(env) && isGlobal(env.expression, "process")) return key;
    } else if ((ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value))
      && ts.isPropertyAccessExpression(value.expression) && isGlobal(value.expression.expression, "process")) {
      return environmentAccessKey(value);
    }
  };
  const reviewedFixture = serial && reviewedFixtureNodes(tree, serial.group);
  const { knownPath, possibleMember, constructsUrl } = pathInspector(module, environmentKey, loadModule);
  const lineOf = (node: ts.Node) => tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const fsApi = moduleBindings(bindings, /^node:fs$/, ["mkdtempSync"], undefined, "const");
  const writeOperations = (callee: ts.Expression) => {
    const operations = new Map<string, "known" | "possible" | "file-handle">();
    for (const reference of moduleReferences(callee, bindings, "possible")) {
      for (const [specifier, ...members] of origins(tree.fileName, reference, "possible")) {
        if (!filesystem.test(specifier ?? "")) continue;
        if (members[0] === defaultImport || members[0] === "default") members.shift();
        const promisesModule = specifier?.endsWith("/promises");
        const promisesMember = !promisesModule && members[0] === "promises";
        if (promisesMember) members.shift();
        const member = members.join(".");
        if (member === "open" && (promisesModule || promisesMember)) {
          // Even a read-only FileHandle can mutate metadata.
          operations.set(member, "file-handle");
        } else if (writeDestinations.has(member)) {
          if (!operations.has(member)) operations.set(member, "known");
        } else if (!otherFilesystemApis.has(member)) effects.add(`unresolved filesystem operation at line ${lineOf(callee)}`);
      }
    }
    const name = ts.isIdentifier(callee) ? callee.text
      : ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee) ? accessedMember(callee) : undefined;
    if (name && writeDestinations.has(name) && !operations.has(name)) {
      // Keep the legacy name-based check for syntactically recognizable destinations.
      const knownWriter = ts.isIdentifier(callee) ? isGlobal(callee, name)
        : (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) && filesystemObject(callee.expression);
      operations.set(name, knownWriter ? "known" : "possible");
    }
    return operations;
  };
  if (!serial && valueReferences(source).some(module => /^(?:fast-glob|globby|tinyglobby|glob)(?:\/|$)/.test(module))) effects.add("directory traversal");
  const filesystemObject = (node: ts.Node) => namespaces.has(node.getText(tree))
    || (ts.isPropertyAccessExpression(node) && node.name.text === "promises" && namespaces.has(node.expression.getText(tree)));
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue;
    const specifier = statement.moduleSpecifier.text;
    if (!/^(?:node:)?fs(?:\/promises)?$/.test(specifier)) continue;
    const clause = statement.importClause;
    if (clause?.name) namespaces.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements) {
      if (binding.isTypeOnly) continue;
      const imported = (binding.propertyName ?? binding.name).text;
      if (!serial && directoryApis.has(imported)) effects.add("directory traversal");
    }
  }
  const visit = (node: ts.Node) => {
    if (support && !serial && ts.isIdentifier(node) && node.text === "BACKUP_DIRECTORY") effects.add("shared filesystem path");
    if (ts.isPropertyAccessExpression(node)) {
      if (!serial && filesystemObject(node.expression) && directoryApis.has(node.name.text)) effects.add("directory traversal");
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      if (!serial && filesystemObject(node.expression) && directoryApis.has(node.argumentExpression.text)) effects.add("directory traversal");
    }
    if (scanWrites && ts.isCallExpression(node)) {
      for (const [operation, writer] of writeOperations(node.expression)) {
        const knownWriter = writer !== "possible";
        if (support && !serial && node.arguments.some(argument => {
          const value = resolveAlias(argument, "all");
          const text = ts.isStringLiteralLike(value) ? value.text : ts.isTemplateExpression(value) ? value.head.text : "";
          return sharedSupportPath.test(text) || sharedSupportPath.test(posix.normalize(text));
        })) effects.add("shared filesystem path");
        for (const index of writeDestinations.get(operation)!) {
          const argument = node.arguments[index];
          if (!argument) {
            if (knownWriter) effects.add(`missing filesystem destination at line ${lineOf(node)}`);
            continue;
          }
          const flags = node.arguments[1];
          if (writer !== "file-handle" && (operation === "open" || operation === "openSync") && flags
            && ts.isStringLiteralLike(flags) && ["r", "rs", "sr"].includes(flags.text)) continue;
          const target = knownPath(argument);
          const normalized = target === undefined ? undefined : posix.normalize(target);
          const onSharedMemory = target !== undefined && writesSharedMemory(target);
          if (onSharedMemory && normalized === "/dev/shm/scopesigma-d081-fixture-" && reviewedFixture?.(argument)
            && ts.isIdentifier(node.expression) && fsApi(node.expression) === "mkdtempSync") {
            const binding = declaration(node.expression);
            if (binding && ts.isImportSpecifier(binding)) continue;
          }
          const privatePath = target !== undefined && !target.includes(unknownPath)
            && (normalized === privateTmp || normalized?.startsWith(`${privateTmp}/`));
          const value = resolveAlias(argument, "all");
          if ((target === undefined || target.includes(unknownPath)) && constructsUrl(value)) {
            effects.add(`unresolved filesystem URL destination at line ${lineOf(argument)}`);
            continue;
          }
          if (serial) {
            if (privatePath) continue;
            // The reviewed SSH PATH fixture executes these tools through links
            // in its temporary bin directory. Still check each link destination.
            if (operation === "symlinkSync" && index === 0 && reviewedFixture?.(argument)
              && (normalized === "/bin/bash" || normalized === "/usr/bin/dirname")) continue;
            if (onSharedMemory) {
              effects.add("shared filesystem path");
              effects.add(`${sharedMemoryWrite} at line ${lineOf(argument)}`);
              continue;
            }
            const joined = ts.isCallExpression(value) && possibleMember(value.expression, pathModule, ["join", "resolve"]);
            // A relative path that climbs out of the working directory can reach any
            // shared tree (e.g. ../repo/reports/private/x), so it fails closed.
            const escapesWorkingDirectory = normalized === ".." || normalized?.startsWith("../") === true;
            const shared = normalized !== undefined
              && (posix.isAbsolute(normalized) || escapesWorkingDirectory
                || sharedReportsPath.test(normalized) || sharedReportsPath.test(target ?? ""));
            if (target === undefined || target.includes(unknownPath)) {
              if (knownWriter) unresolvedWrites.push(argument);
              else if (joined || shared) effects.add(`unresolved shared filesystem path at line ${lineOf(argument)}`);
              continue;
            }
            if (shared || joined) effects.add("shared filesystem path");
          } else if (onSharedMemory) {
            effects.add(`${sharedMemoryWrite} at line ${lineOf(argument)}`);
          } else if (support && normalized !== undefined && (sharedSupportPath.test(normalized) || sharedSupportPath.test(target ?? ""))) {
            effects.add("shared filesystem path");
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  if (serial && unresolvedWrites.length) {
    const ranges = unresolvedWrites.map(argument => [argument.getStart(), argument.end]);
    const key = `${serial.group}/${tree.fileName}`;
    const digest = fixtureFileDigest(JSON.stringify([tree.text, ranges]));
    if (reviewedDynamicWrites.get(key) !== digest) {
      effects.add("shared filesystem path");
      for (const argument of unresolvedWrites) {
        effects.add(`unresolved shared filesystem path at line ${lineOf(argument)} (review digest ${digest})`);
      }
    }
  }
  if (serial && reviewedFixture) {
    serialDatabaseProblems(tree, serial.group, serial.resource, support,
      bindings, environmentKey, node => reviewedFixture(node) || serial.reviewedLiterals.has(node), serial.isDatabaseTarget, serial.reviewedCalls, message => effects.add(message));
  }
  return effects;
}

function filesystemScan(files: ReadonlySet<string>, read: (file: string) => string) {
  const candidates = new Set<string>();
  const reachable = new Set<string>();
  const consumers = new Map<string, string[]>();
  for (const file of files) {
    if (!executableScript.test(file)) continue;
    const source = read(file);
    if (filesystemCandidates.test(source)) candidates.add(file);
    if (/["'](?:node:)?fs(?:\/promises)?["']/.test(source)) reachable.add(file);
    for (const reference of valueReferences(source)) {
      const dependency = resolveReference(file, reference, files);
      if (!dependency) continue;
      const previous = consumers.get(dependency) ?? [];
      previous.push(file);
      consumers.set(dependency, previous);
    }
  }
  for (const dependency of reachable) {
    for (const consumer of consumers.get(dependency) ?? []) {
      candidates.add(consumer);
      if (/\b(?:export|exports)\b/.test(read(consumer))) reachable.add(consumer);
    }
  }
  return candidates;
}

function inspectModule(file: string, source: string): InspectedModule {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  return { tree, bindings: staticBindings(tree) };
}

function serialImports({ tree, bindings }: InspectedModule, say: (message: string) => void,
  onReference?: (specifier: string, node: ts.Node) => void): string[] {
  const imports = new Set<string>();
  const add = (specifier: ts.Expression | undefined, node: ts.Node) => {
    const value = specifier && bindings.resolveAlias(specifier);
    if (value && ts.isStringLiteralLike(value) && !/^(?:\/|file:)/.test(value.text)) {
      imports.add(value.text);
      onReference?.(value.text, node);
    } else {
      const { line } = tree.getLineAndCharacterOfPosition(node.getStart(tree));
      say(`cannot resolve value import at line ${line + 1} in ${tree.fileName}: expected a static module specifier`);
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      if (!clause?.isTypeOnly && (clause?.name || !named || !ts.isNamedImports(named)
        || !named.elements.length || named.elements.some(item => !item.isTypeOnly))) add(node.moduleSpecifier, node);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) {
      const clause = node.exportClause;
      if (!clause || !ts.isNamedExports(clause)
        || !clause.elements.length || clause.elements.some(item => !item.isTypeOnly)) add(node.moduleSpecifier, node);
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, node);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || bindings.isGlobal(callee, "require")
        || (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
          && callee.expression.text === "vi" && callee.name.text === "mock")) add(node.arguments[0], node);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return [...imports];
}

const executableScript = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const namedScript = /\.(?:[cm]?[jt]s|[jt]sx|sh|py)$/;
const nodeRunners = new Set(["node", "nodejs", "tsx", "node_modules/.bin/tsx", "/usr/bin/node", "/usr/local/bin/node"]);
const shellRunners = /^(?:ba|da|z)?sh$|^python(?:3(?:\.\d+)?)?$/;
const childProcess = /^(?:node:)?child_process$/;
const selfRun = ["node_modules/vitest/vitest.mjs", "run", "src/verification/task-cleanup.test.ts", "-t", "^permission check:", "--reporter=json"];
const preloadFlag = /^(--import|--require|-r|--loader|--experimental-loader)(?:=(.*))?$/;

// These launches use synthetic worktrees, inline fixture code, or the recovery
// client tools. A review covers the diagnostic, declaration, and local caller sites.
const reviewedLaunches = new Map<string, ReadonlySet<string>>([
  ["gate-wrapper/src/verification/gate-wrapper.test.ts", new Set([
    "5491ba951556d1caf6362acda1ee979d8993ddfd529dd617c434e4a7db38e12a", // copied gate runner in the temporary checkout
    "d67befcd1c8d623391731ff92a6e43e3d624d7e60589e40b3b13b90be7823a6c", // PTY in the temporary checkout
    "2861f232ed9d977fe39f28e0588c713e5308b580c6292644e3ff15e19555026b", // gate runner with fixture-local tools
    "e0d7b63bc3c9e5ec751ff9384a6983b1a1f542451803e94cfacb965e640f48a7", // gate runner with a fixture PTY or pipe
    "cc56b09380f806d448d5bb1bc776e62aabd6245eb3ac8fcce48e6bfd639843f5", // inline Python in the temporary checkout
    "1547821c6f1f0400f66a87e56fba588ed9da4240b8a9efbe7b7218581fd056e1", // gate runner with stalled stub
    "0ff99e2d45e218f5bbc9c7b315dc3f55b0f92de11f1ab477d677c033e34bad61", // gate runner with fixture preload
    "4dfec3ab1b6189a196637ea01f4484b10543afc77a2ad0b464484aa2d4a29226", // temporary lock and stalled stub
    "6bf482e41f2b29ba5fb44d1ce471abdb779433980afdf06878937fff15e19eb2", // probe fixture lock
    "543005a5c3c54b309abc918596f04cdc83909eb401be0d8f4bedf6d0a9c175ff", // temporary lock and TERM stub
    "67a9a48e9dc3494d826c820828c2bac33106c27534c1c09d1d6d00b3596dccd1", // probe fixture lock
    "67415144763768782d1e71bba4eb474f8514e770a6cecd1011412025c97f1762", // inline Python for fixture lock and worker
    "8e9d1e5f26c19e43ecc70aa559270221afc3866917374ec24c4ce8cd0923f7e2", // probe fixture lock
    "15ebc100872534c3c324bfb67ad4849661a21c6934f19ead427a0e2fb28913c1", // inline Python runs transport in the fixture checkout
    "2c8b6aab690ed15b2eb9f11b9e14727ddfc4e0ab184625f0ed5865919037cbb7", // shard supervisor with the fixture config
    "518f4c64cbef3142a22dd475909bde26c88588cfd031096107df41d17a764a34", // locate the host interpreter for the fixture trampoline
    "b92838f0b44ab0f8217cf2d279aed408d669e081aee7dfb58faa0d6b52e4815b", // locate the host interpreter for the fixture trampoline
    "984d76c801c752267c83a07161e58956c8a8a7127a38cc00e9d49857f14b9e1c", // inline Bash with private status evidence
    "407f8a404bb9ae7e7eaafa200b9189bb0855c3f147fb9842dcb4b6f779a1a80d", // retry private status evidence
    "ea231defc2699bd481ebb131bad7b0c9be8bb3c52840e130b13b9be032232e40", // locate the host interpreter for the fixture trampoline
    "5a38b0e6035056b628e59f2e251cedcd4bd89ab38c505d91b86a636c8433f22f", // gate runner with fixture shard workers
  ])],
  ["gate-wrapper/scripts/dev/gate-process.mjs", new Set([
    "b218497d4c24dba7eb70ab28cf3a793d21926d6c3d3f2cce5082ad91b5e1a458", // relays only the child output over pipes
    "12093fc012d733350b8b631e1f17eadbdd057416c96e01399789b305e77375d0", // runs fixture Node children and stubbed gate commands
  ])],
  ["gate-operations/src/verification/gate-shards-transport.test.ts", new Set([
    "85572090b27b507fd85ceff10144d6ab2250d253f23c54000a245238956b81b7", // offline Python transport contract with stubbed tools
  ])],
  ["gate-operations/src/verification/wave.test.ts", new Set([
    "474f03a6b90df7cf1d32c3ee4f9aeb355cafa91fdc5d058c512a76cabc1fc717", // unittest discovery limited to the reviewed Wave fixtures
  ])],
  ...deployProcessGroups.map(group => [`${group}/src/verification/deploy-scripts-fixture.ts`, new Set([
    "6cd1fbd05294948b15c26d94f62468795b44202dd9b53a83fa4d7d6799ec4704", // git in a synthetic checkout
    "6805fa92a1187166b3377dd9f5f56fbda564da4f4d26ddff6f6010e8245bf1c6", // named scripts copied into the synthetic checkout with stubbed tools
  ])] as const),
  ["deploy-entra/src/config/sign-in-parity.test.ts", new Set([
    "36a045f46bf2417a42466c62f6ccd5d4d2634eb6da3db0e780ead73e0f6c01fd", // reads the synthetic dotenv via checks.py
  ])],
  ["deploy-scripts/src/verification/deploy-scripts.test.ts", new Set([
    "2268ce89e9453cfce5f6a6325acd0cdfbc9ceecfff03172912d6afe86c431971", // publishes a gate status from synthetic evidence with fixture-local gh
    "3aafd4e2a477476a9b47fdbb9007dd615ea7592ba0da0c1bf7c6fd79944cb058", // copied deploy script in a temporary checkout
    "4c95a875206d3ea2fa5cceb3d38c964d6a18feee692963c06f751dd24ebd99a2", // inline served-checkout fixture
    "bd72c1304528e215c6087a6d03b11b69faa0191fa24ccd2a1f608b3749f29d18", // inline deploy shell fixture
    "fb241eed7bc77314251d296fd560a6a78f8012dc8a53dc5017ca2b3c71c2aab5", // probe the private fixture lock without waiting
    "3bfacdb54d6aecb02897e72543269a180fcdbf90963b45be114f4461684705a5", // exercise the synthetic lock descriptor with the three copied scripts
  ])],
  ["deploy-entra/src/verification/deploy-entra.test.ts", new Set([
    "2408a49a455a6756e832959996e1a739ed7f89c7ae58ded4950fb58d9ef9fdb4", // fixture-local fake Docker executable
  ])],
  ["deploy-cutover/src/verification/deploy-cutover.test.ts", new Set([
    "e90ea72aaba7962cc56f734f1eb1f5b00c7f6a85b740bb165ef42b481a5cb067", // read-only maintenance check in the temporary checkout
    "46f01598ea5e6915d3ed0d78cea2a1ca88953a79b2435bca832b74db9ce68d01", // quarantine a synthetic checkout environment
    "2dc42324844b6040bfc3ec756fb815fbfae6db30eaa69f7159e7cf006b8b99ac", // tamper with the snapshot while Docker is stubbed
    "c37ba4e1c13bf37b22938f79735da0f9fbfe08dd5385364c09c46008d126aa0f", // disposable helper init in a synthetic linked worktree
    "8a7d750756402a078f7d89a23900bb1519e83c91cea3498c3928e3245d707f22", // inline disposable-site guard in a synthetic linked worktree
    "d7c644a4114c0858bf3e6ca594eb16d4b4d519b76e635882ba3812ccf74c5914", // disposable helper bootstrap with a rejected fake Compose plan
    "63e2ced9a797aea49aefeeb357faa6c4af450835e0c28f8d3e9c9649f49ebaf6", // quarantine a synthetic linked worktree before teardown
    "4ce4c315d04b330da207973c8e62a180c7d1d0a71354e5cf64e2aaf3efbdc13c", // disposable helper teardown with fixture-local Docker
  ])],
  ["release-update/tests/release/update-e2e-fixture.test.mjs", new Set([
    "c53b1de180b57aa43eee94d4804b569675d3145aa9aa63ba2618eefaa59e8db7", // verify fixture checksums
    "9177002d0622631bf6810661560c6d98c368b848e52afecb91f0d3961ed4905c", // verify fixture checksums
  ])],
  ["release-update/tests/release/update-metadata.test.mjs", new Set([
    "da0f5e193aa44fb44a78f87c1401e31225e725c6c3fca7c5fd12daabfc45b0c8", // release metadata CLI fixture
    "ccadebc32c686449096657f1941d1125b8a857ba7992510d92ed48611afc9500", // release metadata CLI fixture (D-209 placeholder test)
    "9fa088ca6b2c3034c48b94e316d06b19d603c89986b9bf6b0c28a2c18496e837", // release metadata CLI fixture (D-209 placeholder test)
    "a989e8a1e0797adfc8924ae90fd50bebc5513f45df6225db52f72545a87f25a9", // release metadata CLI fixture
    "4c57c9de92eb1c8b2ca4755dba7aea4393d48cb165457819b913c32e9492d3de", // release metadata CLI fixture
    "d69a83c317576897584c4ab9e9e1b8058a73aa06e5951e85e66ed4d12878d7e3", // release metadata CLI fixture
    "dd5466cb252cd8ff7d108b46edab9f3171241a5ad974139bb160133947858048", // inline Node filesystem fault injection
    "9258079501d7717136de026ce630937f518dc3cc12fede1bdfe9f8515ec10a80", // release metadata CLI fixture
    "251fedb478b1067b6445e6edfb16af4d78d659eaa361708255b6b932d04c5277", // release metadata CLI fixture
  ])],
  ["restore-drill/src/verification/restore-drill.test.ts", new Set([
    "88a69c02165520c982860d55b0a7b208ae00eb647d901facff9d985d47ac7351", // tar creates a synthetic restore archive.
    "24f4e2338202e8bfbd1eea2f092cb82a14583b1fee2106839cb829863442c1f8", // tar creates a synthetic manifest archive.
    "68b4fa89e24fb07468197ef5aaddb0dd2a8a5d9ce2bfb214aacea961da593915", // restore drill script with synthetic inputs
    "a5f382fed990b6f33c09c2c29b29e56408a14095cbf2ee4a7f35e15e263ecc31", // Python creates synthetic restore archive
    "c26debbfb9291ae349db49b0a0146a84829e515243374945e5103231d8a2403f", // interactive shell in the synthetic restore fixture
    "53f8c59cb62b3db2e764caca695fcff537189567325e7e181e64d828dd7ab041", // Python creates archive metadata
    "1f88e122be5bd37d09fd35a774c89c5f958a5a2f62d8b07d38a113342ea23a1f", // Python creates a synthetic archive
    "d6e8290a8ad3713e352cfd095598bf6d2c0ae6f96898a51fd4443dba1fb50b4a", // Embedded Python config and container guards with synthetic JSON inputs.
    "7840d3c484a652aaf0627c74a34763b66840e60bf4b40b311713299b47221288", // Python archive extraction fixture
    "fe2154ee77e864753f5b83e2b865bb08c585fb37dde3cb8dd2eec15cd585093a", // Python private manifest extraction fixture
  ])],
  ["task-cleanup/src/verification/task-cleanup.test.ts", new Set([
    "e5e111cf139e30eb725159e6d10410e6cb15500ea4edf55ca3c0e4d5efcae23d", // git in a synthetic repository
    "da8039420db8d88c89c07e5a9c9622239fb8b4e31cff15871ae1f5f6f74a6a47", // task cleanup and teardown in a synthetic repository
    "c0f4bf870d6f382193508cc5fe1e19385f6299caca9e1cc10f631de4ca6a2058", // task cleanup in a synthetic repository with a marker
    "b96be2db4c15606c9154e22ba6dca695177bb5fd1968c107f95cc79984b9db10", // tool lookup for the stub toolbox
  ])],
  ["write-protocol/scripts/ops/database-recovery.ts", new Set([
    "aa7486889be5c7ca271f7465c60bf8e27f85c265aaa46f9ff37f4033a630cf3b", // recovery pg_dump/pg_restore wrapper
  ])],
]);

function topLevelStatement(node: ts.Node): ts.Node {
  while (!ts.isSourceFile(node.parent)) node = node.parent;
  return node;
}

function launchCallerSites(tree: ts.SourceFile, bindings: StaticBindings) {
  const references = new Map<ts.Declaration, ts.Identifier[]>();
  const cache = new Map<ts.Declaration, string[]>();
  let indexed = false;
  const index = (node: ts.Node) => {
    if (ts.isIdentifier(node)) {
      const declaration = bindings.declaration(node);
      if (declaration && (declaration as ts.NamedDeclaration).name !== node) {
        const uses = references.get(declaration) ?? [];
        uses.push(node);
        references.set(declaration, uses);
      }
    }
    ts.forEachChild(node, index);
  };
  const owner = (node: ts.Node): ts.Declaration | undefined => {
    for (let ancestor = node.parent; !ts.isSourceFile(ancestor); ancestor = ancestor.parent) {
      if (ts.isFunctionDeclaration(ancestor)) return ancestor;
      if ((ts.isArrowFunction(ancestor) || ts.isFunctionExpression(ancestor))
        && isConstDeclaration(ancestor.parent)) return ancestor.parent;
    }
  };
  return (node: ts.Node) => {
    const helper = owner(node);
    if (!helper) return [];
    const existing = cache.get(helper);
    if (existing) return existing;
    if (!indexed) { index(tree); indexed = true; }

    const sites: string[] = [];
    const seen = new Set<ts.Declaration>();
    const collect = (declaration: ts.Declaration) => {
      if (seen.has(declaration)) return;
      seen.add(declaration);
      for (const use of references.get(declaration) ?? []) {
        const statement = topLevelStatement(use);
        // Include literal arguments and call position. Escaping the binding
        // also changes the digest, even when there is no direct call yet.
        sites.push(JSON.stringify([statement.getStart(), statement.getText(), use.getStart() - statement.getStart()]));
        let expression: ts.Expression = use;
        while (wrapsExpression(expression.parent)) expression = expression.parent;
        const caller = isConstDeclaration(expression.parent) && expression.parent.initializer === expression
          ? expression.parent : owner(use);
        if (caller) collect(caller);
      }
    };
    collect(helper);
    const result = sites.sort();
    cache.set(helper, result);
    return result;
  };
}

function launchDigest(call: ts.CallExpression, node: ts.Node, reason: string, bindings: StaticBindings,
  callerSites: readonly string[]): string {
  const statement = topLevelStatement(call);
  const start = statement.getStart();
  const dependencies = new Set<ts.Declaration>();
  const collect = (value: ts.Node) => {
    if (ts.isIdentifier(value)) {
      const declaration = bindings.declaration(value);
      if (declaration && !dependencies.has(declaration)
        && (declaration.getStart() < start || declaration.end > statement.end)) {
        dependencies.add(declaration);
        if (ts.isVariableDeclaration(declaration) && declaration.initializer) collect(declaration.initializer);
      }
    }
    ts.forEachChild(value, collect);
  };
  collect(call);
  const original = fixtureFileDigest(JSON.stringify([
    statement.getText(), call.getStart() - start, node.getStart() - start, reason,
    [...dependencies].map(declaration => declaration.getText()),
  ]));
  const digest = callerSites.length ? fixtureFileDigest(JSON.stringify([original, callerSites])) : original;
  return digest;
}

function spawnedScripts({ tree, bindings }: InspectedModule, group: string, resource: string, files: ReadonlySet<string>,
  origins: ReturnType<typeof moduleOrigins>, expectedFixtures: ReadonlySet<string>, say: (message: string) => void,
  onEntry: (file: string, node: ts.Node) => void): string[] {
  const { declaration, resolveAlias, isGlobal } = bindings;
  const utilApi = moduleBindings(bindings, /^(?:node:)?util$/, ["promisify"], undefined, "const");
  const pathApi = moduleBindings(bindings, /^(?:node:)?path$/, ["resolve", "join"], "posix", "const");
  const processMember = (expression: ts.Expression, name: string) => {
    const value = resolveAlias(expression);
    if ((ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value))
      && accessedMember(value) === name && isGlobal(resolveAlias(value.expression), "process")) return true;
    const binding = ts.isIdentifier(value) && declaration(value);
    const object = binding && ts.isBindingElement(binding) && objectBinding(binding);
    return !!object && object.properties.length === 1 && object.properties[0] === name
      && isGlobal(resolveAlias(object.initializer), "process");
  };
  const pathText = (node: ts.Expression, seen = new Set<ts.Expression>()): string | undefined => {
    const value = resolveAlias(node);
    if (ts.isStringLiteralLike(value)) return value.text;
    if (!ts.isCallExpression(value) || seen.has(value)) return;
    if (processMember(value.expression, "cwd") && !value.arguments.length) return repositoryRoot;
    const pathOperation = pathApi(value.expression);
    if (!pathOperation) return;
    const chain = new Set(seen).add(value);
    const parts = value.arguments.map(argument => pathText(argument, chain));
    if (!parts.every((part): part is string => part !== undefined)) return;
    if (pathOperation === "resolve") return posix.resolve(repositoryRoot, ...parts);
    return posix.join(...parts);
  };
  const inputs = new Set<string>();
  const launchReviews = reviewedLaunches.get(`${group}/${tree.fileName}`);
  const callerSites = launchCallerSites(tree, bindings);
  const refusals: { node: ts.Node; reason: string; digest?: string }[] = [];
  let launch: ts.CallExpression | undefined;
  const refuse = (node: ts.Node, reason: string) => {
    const digest = launchReviews && launch ? launchDigest(launch, node, reason, bindings, callerSites(launch)) : undefined;
    refusals.push({ node, reason, digest });
  };
  const report = (node: ts.Node, reason: string) => {
    const { line } = tree.getLineAndCharacterOfPosition(node.getStart(tree));
    say(`cannot resolve spawned script at line ${line + 1} in ${tree.fileName}: ${reason}`);
  };

  const inspectedLiterals = new Map<ts.Expression, Set<ts.Expression>>();
  const inspectLiteral = (node: ts.Expression, value: ts.Expression) => {
    const uses = inspectedLiterals.get(value) ?? new Set();
    inspectedLiterals.set(value, uses.add(node));
  };
  const argumentLists = (node: ts.Expression, spread = false, seen = new Set<ts.Expression>()): ts.Expression[][] | undefined => {
    const value = resolveAlias(node);
    if (seen.has(value)) return;
    const chain = new Set(seen).add(value);
    // A spread can select between finite inline arrays. A computed spread can
    // change the launch and is never part of a static argument proof.
    let inline = node;
    while (wrapsExpression(inline)) inline = inline.expression;
    if (spread && inline === value && ts.isConditionalExpression(value)) {
      const left = argumentLists(value.whenTrue, true, chain);
      const right = argumentLists(value.whenFalse, true, chain);
      if (left && right && left.length + right.length <= 16) return [...left, ...right];
      return;
    }
    if (!ts.isArrayLiteralExpression(value)) return;
    inspectLiteral(node, value);
    let lists: ts.Expression[][] = [[]];
    for (const element of value.elements) {
      const alternatives = ts.isSpreadElement(element) ? argumentLists(element.expression, true, chain) : [[element]];
      if (!alternatives || lists.length * alternatives.length > 16) return;
      lists = lists.flatMap(list => alternatives.map(tail => [...list, ...tail]));
    }
    return lists;
  };
  const add = (node: ts.Node, path: string, cwd: string, preload = false) => {
    const entry = path.startsWith(repositoryRoot + "/") ? path.slice(repositoryRoot.length + 1)
      : !posix.isAbsolute(path) ? posix.join(cwd, path) : undefined;
    if (!entry) return refuse(node, "expected a repository-relative filename");
    if (!files.has(entry)) return refuse(node, `missing repository file ${entry}`);
    if (executableScript.test(entry)) {
      inputs.add(entry);
      onEntry(entry, launch ?? node);
    } else if (resource === "cluster" || preload) refuse(node, `opaque repository entry point ${entry}`);
    else if (!expectedFixtures.has(entry)) refuse(node, `opaque entry point lacks a derived fixture binding: ${entry}`);
  };

  type ScriptArgument = { node: ts.Node; text: string | undefined };
  const asArguments = (list: readonly ts.Expression[]): ScriptArgument[] => list.map(node => ({ node, text: pathText(node) }));
  const checkPreload = (args: readonly ScriptArgument[], index: number, cwd: string, allowTsx = false): number | undefined => {
    const argument = args[index]!;
    const match = argument.text && preloadFlag.exec(argument.text);
    const shortPath = !match && argument.text?.startsWith("-r") && !argument.text.startsWith("--") ? argument.text.slice(2) : undefined;
    if (!match && shortPath === undefined) return;
    const path = shortPath ?? (match ? match[2] ?? args[++index]?.text : undefined);
    if (allowTsx && match && match[1] === "--import" && path === "tsx") {
      // The repository's pinned package is its TypeScript runner.
      return index;
    }
    if (path && executableScript.test(path) && /^(?:\.\.?\/|\/)/.test(path)) add(argument.node, path, cwd, true);
    else refuse(argument.node, "expected a static repository preload filename");
    return index;
  };
  const checkPreloadOptions = (args: readonly ScriptArgument[], cwd: string, option: string) => {
    for (let index = 0; index < args.length; index++) {
      const end = checkPreload(args, index, cwd);
      if (end === undefined) refuse(args[index]!.node, `expected only static repository preload flags in ${option}`);
      else index = end;
    }
  };

  const optionsOf = (node: ts.Expression | undefined, call: ts.CallExpression, runsNode: boolean) => {
    const properties = new Map<string, ts.Expression>();
    if (node) {
      const options = resolveAlias(node);
      if (!ts.isObjectLiteralExpression(options)) return refuse(node, "expected a static subprocess options object");
      inspectLiteral(node, options);
      for (const property of options.properties) {
        const name = property.name && staticPropertyName(property.name);
        if (name === undefined || name === "__proto__") return refuse(property, "expected a static subprocess option name");
        if (ts.isPropertyAssignment(property)) properties.set(name, property.initializer);
        else if (ts.isShorthandPropertyAssignment(property)) properties.set(name, property.name);
        else return refuse(property, "expected a static subprocess option value");
      }
    }
    const workingDirectory = properties.get("cwd");
    const resolvedDirectory = workingDirectory ? pathText(workingDirectory) : ".";
    const cwd = resolvedDirectory === repositoryRoot ? "." : resolvedDirectory?.startsWith(repositoryRoot + "/")
      ? resolvedDirectory.slice(repositoryRoot.length + 1) : resolvedDirectory && posix.normalize(resolvedDirectory);
    if (cwd === undefined || posix.isAbsolute(cwd) || cwd === ".." || cwd.startsWith("../")) {
      return refuse(workingDirectory ?? call, "expected a repository-relative working directory");
    }
    const shell = properties.get("shell");
    if (shell && resolveAlias(shell).kind !== ts.SyntaxKind.FalseKeyword) return refuse(shell, "expected shell execution to be disabled");
    const execPath = properties.get("execPath");
    if (execPath && !processMember(execPath, "execPath") && !nodeRunners.has(pathText(execPath) ?? "")) {
      return refuse(execPath, "expected a static Node executable");
    }
    const execArgv = properties.get("execArgv");
    if (execArgv) {
      const lists = argumentLists(execArgv);
      if (!lists) refuse(execArgv, "expected an immutable execArgv list");
      else for (const list of lists) checkPreloadOptions(asArguments(list), cwd, "execArgv");
    }
    const suppliedEnv = properties.get("env");
    if (suppliedEnv) {
      const env = resolveAlias(suppliedEnv);
      if (!processMember(env, "env") && ts.isObjectLiteralExpression(env)) {
        inspectLiteral(suppliedEnv, env);
        let nodeOptions: ts.Expression | undefined;
        let unknown = false;
        for (const property of env.properties) {
          if (ts.isSpreadAssignment(property) && processMember(property.expression, "env")) {
            // Same ambient environment as omitting env. A later property can override it.
            if (nodeOptions) unknown = true;
            continue;
          }
          const key = property.name && staticPropertyName(property.name);
          if (key === undefined || key === "__proto__") unknown = true;
          if (key === "NODE_OPTIONS") {
            unknown ||= !ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property);
            nodeOptions = ts.isPropertyAssignment(property) ? property.initializer
              : ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
          }
        }
        if (unknown && runsNode) return refuse(suppliedEnv, "cannot determine NODE_OPTIONS");
        if (nodeOptions) {
          const text = pathText(nodeOptions);
          if (text !== "") {
            const words = text && literalShellWords(text);
            if (!words) return refuse(nodeOptions, "expected literal NODE_OPTIONS preload flags");
            checkPreloadOptions(words.map(text => ({ node: nodeOptions, text })), cwd, "NODE_OPTIONS");
          }
        }
      } else if (runsNode && !processMember(env, "env")) {
        return refuse(suppliedEnv, "expected a static environment to inspect NODE_OPTIONS");
      }
    }
    return cwd;
  };

  const checkNode = (call: ts.CallExpression, args: readonly ScriptArgument[], cwd: string) => {
    let testMode = false;
    let entryFound = false;
    let endOfOptions = false;
    for (let index = 0; index < args.length; index++) {
      const { node: argument, text } = args[index]!;
      if (!endOfOptions) {
        if (text === "--test" && index === 0) { testMode = true; continue; }
        if (text === "--") { endOfOptions = true; continue; }
        const last = checkPreload(args, index, cwd, true);
        if (last !== undefined) { index = last; continue; }
      }
      if (text === selfRun[0] || text === repositoryRoot + "/" + selfRun[0]) {
        if (resource === "process" && group === "task-cleanup" && tree.fileName === selfRun[2] && cwd === "."
          && index === 0 && args.length === selfRun.length && args.slice(1).every((argument, index) => argument.text === selfRun[index + 1])) return;
        return refuse(argument, "expected the exact reviewed Vitest self-run argv");
      }
      if (!text || !executableScript.test(text)) return refuse(argument, "expected a static script filename");
      add(argument, text, cwd);
      entryFound = true;
      if (!testMode) return; // Remaining arguments belong to the resolved script.
    }
    if (!entryFound) refuse(call, "no script filename");
  };
  const checkInterpreter = (call: ts.CallExpression, interpreter: string, args: readonly ScriptArgument[], cwd: string) => {
    const first = args[0];
    if (/^(?:ba|da|z)?sh$/.test(interpreter)) {
      if (args.length === 1 && first?.text === "-n") return; // Parse-only stdin.
      if (args.length === 2 && first?.text === "-c" && /^command -v [\w-]+$/.test(args[1]?.text ?? "")) return;
    }
    if (first?.text && namedScript.test(first.text)) add(first.node, first.text, cwd);
    else refuse(first?.node ?? call, "expected a static interpreter script filename");
  };

  const subprocessOrigin = ([specifier, imported, ...rest]: string[], detection: boolean) => {
    if (!specifier || !childProcess.test(specifier) || (!detection && imported === "default")) return;
    const member = imported === defaultImport || imported === "default" ? rest[0] : imported;
    if (member && (detection || rest.length === (imported === defaultImport ? 1 : 0))
      && (subprocessApis.includes(member) || (detection && member === "*"))) return member;
  };
  const operationFor = (expression: ts.Expression) => {
    const callee = resolveAlias(expression);
    const promisified = ts.isCallExpression(callee) && utilApi(callee.expression) && callee.arguments[0];
    const target = promisified || callee;
    const operations = new Set<string>();
    for (const reference of moduleReferences(target, bindings, "const")) {
      for (const origin of origins(tree.fileName, reference, "const")) {
        const operation = subprocessOrigin(origin, false);
        if (operation) operations.add(operation);
      }
    }
    if (operations.size === 1) return operations.values().next().value;
    return subprocessApis.find(name => isGlobal(callee, name));
  };
  const checkCall = (node: ts.CallExpression) => {
    const callee = resolveAlias(node.expression);
    const promisified = ts.isCallExpression(callee) && utilApi(callee.expression) && callee.arguments[0];
    const operation = operationFor(node.expression);
    if (!operation) {
      for (const reference of moduleReferences(promisified || node.expression, bindings, "possible")) {
        if ([...origins(tree.fileName, reference, "possible")].some(origin => subprocessOrigin(origin, true))) {
          return refuse(node, "expected a stable subprocess binding");
        }
      }
      return;
    }
    const [program, args, options] = node.arguments;
    if (!program) return refuse(node, "expected a static executable");
    const executable = pathText(program);
    if (operation === "exec" || operation === "execSync") {
      const words = executable && literalShellWords(executable);
      if (!words) return refuse(program, "expected a literal command with a statically named entry point");
      const [command, ...arguments_] = words;
      if (!command) return refuse(program, "expected a static executable");
      const cwd = optionsOf(args, node, nodeRunners.has(command));
      if (cwd === undefined) return;
      const list = arguments_.map(text => ({ node: program, text }));
      if (nodeRunners.has(command)) checkNode(node, list, cwd);
      else if (namedScript.test(command)) add(program, command, cwd);
      else if (shellRunners.test(command)) checkInterpreter(node, command, list, cwd);
      else refuse(program, "unrecognized shell executable");
      return;
    }
    const isNode = processMember(program, "execPath") || (!!executable && nodeRunners.has(executable));
    if (operation !== "fork" && !isNode && (!executable || !/^[\w./-]+$/.test(executable.replace(repositoryRoot + "/", "")))) {
      return refuse(program, "expected a static executable");
    }
    const usesArgv = args && ts.isArrayLiteralExpression(resolveAlias(args));
    const usesOptions = args && ts.isObjectLiteralExpression(resolveAlias(args));
    const argumentNode = usesOptions && !options ? undefined : args;
    const optionNode = usesOptions && !options ? args : options;
    if (argumentNode && !usesArgv) return refuse(argumentNode, "expected a finite immutable argument list");
    const lists = argumentNode ? argumentLists(argumentNode) : [[]];
    if (!lists) {
      return refuse(argumentNode ?? node, "expected a finite immutable argument list");
    }
    const cwd = optionsOf(optionNode, node, operation === "fork" || isNode || (!!executable && executableScript.test(executable)));
    if (cwd === undefined) return;
    if (operation === "fork") {
      if (executable && executableScript.test(executable)) add(program, executable, cwd);
      else refuse(program, "expected a static fork filename");
    } else if (isNode) {
      for (const list of lists) checkNode(node, asArguments(list), cwd);
    } else if (executable && shellRunners.test(executable)) {
      for (const list of lists) checkInterpreter(node, executable, asArguments(list), cwd);
    } else if (executable && namedScript.test(executable)) {
      add(program, executable, cwd);
    } else if (executable) {
      refuse(program, "unrecognized executable");
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      launch = node;
      checkCall(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);

  if (inspectedLiterals.size) {
    const checkLiteralUses = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        const value = resolveAlias(node);
        const uses = inspectedLiterals.get(value);
        if (uses) {
          let expression: ts.Expression = node;
          while (wrapsExpression(expression.parent)) expression = expression.parent;
          const parent = expression.parent;
          const variable = isConstDeclaration(parent) && ts.isIdentifier(parent.name) ? parent : undefined;
          const statement = variable?.parent.parent;
          const exported = statement && ts.isVariableStatement(statement)
            && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
          if ((!variable || exported) && !uses.has(expression)) {
            report(node, ts.isArrayLiteralExpression(value) ? "argument list may be mutated or escape" : "subprocess options may be mutated or escape");
          }
        }
      }
      ts.forEachChild(node, checkLiteralUses);
    };
    checkLiteralUses(tree);
  }
  const counts = new Map<string, number>();
  for (const { digest } of refusals) if (digest) counts.set(digest, (counts.get(digest) ?? 0) + 1);
  for (const { node, reason, digest } of refusals) {
    if (!digest || !launchReviews?.has(digest) || counts.get(digest) !== 1) {
      report(node, reason);
    }
  }
  return [...inputs];
}

// Writer digests bind unresolved arguments inside the writer. These separate
// records bind every executable import/launch chain that supplies their input.
const reviewedDestinationSuppliers = new Map<string, ReadonlyMap<string, string>>([
  ["write-protocol/scripts/ops/database-recovery.ts", new Map([
    ["src/application/admin-purge-service.ts -> scripts/ops/database-recovery.ts", "9c696fd5270b5423c5167a5a3ea083c312e31ed7394171af35b1def04f1190d6"],
    ["src/application/diagnostics/backup.ts -> scripts/ops/database-recovery.ts", "291d84615637089cdf87cbe8302f09c4b53940731f11966ccdaf2cd22cdb08dd"],
    ["src/application/write-protocol.integration.test.ts -> src/application/admin-purge-service.ts", "75c342e367e4971487af5d48948a5fb4119bd579377ccf9fea60f405518b6ce2"],
    ["src/application/admin-purge-service.ts -> src/application/diagnostics/backup.ts", "dc56ff46f97c1f481a220c088ce6665bbfb48207bb68abb6ecaeb47af0b599ea"],
  ])],
  ["integrity-audit/scripts/ops/recalculation-parity.ts", new Map([
    ["src/application/recalculation-parity.integration.test.ts -> scripts/ops/recalculation-parity.ts", "032fadc006ef6d4b75da2f4a79f504d6138f8f30c23c4f9b8c01282fb2173c4a"],
  ])],
]);

function destinationSuppliers(group: string, inspect: (file: string) => InspectedModule) {
  const incoming = new Map<string, Map<string, ts.Node[]>>();
  const record = (from: string, target: string, site: ts.Node) => {
    const consumers = incoming.get(target) ?? new Map<string, ts.Node[]>();
    const sites = consumers.get(from) ?? [];
    sites.push(site);
    consumers.set(from, sites);
    incoming.set(target, consumers);
  };
  const check = (writer: string, say: (message: string) => void) => {
    const reviewed = reviewedDestinationSuppliers.get(`${group}/${writer}`);
    if (!reviewed) return;
    const ancestry = new Set([writer]);
    for (const target of ancestry) {
      for (const [file, sites] of incoming.get(target) ?? []) {
        const { tree } = inspect(file);
        // Scope each review to its edge, caller source, and every import or
        // launch site. Source bytes include local destination declarations,
        // aliases, argv assembly, and use sites that forward them.
        const digest = fixtureFileDigest(JSON.stringify([tree.text, sites.map(site => [site.getStart(), site.end])]));
        if (reviewed.get(`${file} -> ${target}`) !== digest) {
          const line = tree.getLineAndCharacterOfPosition(sites.at(-1)!.getStart()).line + 1;
          say(`unreviewed destination supplier at line ${line} in ${file} for ${writer} via ${target} (review digest ${digest})`);
        }
        ancestry.add(file);
      }
    }
  };
  return { record, check };
}

/** Conservative static guard; computed imports still require allowlist review. */
export function dbIsolatedProblems(groups: UnitTestGroups, performanceFiles: readonly string[], files: ReadonlySet<string>, read: (file: string) => string): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  // Many allowlisted files share the same application graph. Inspect each module
  // once per guard call, without changing which file receives each diagnostic.
  const sources = new Map<string, string>(), imports = new Map<string, string>();
  const inspected = new Map<string, Set<string>>(), modules = new Map<string, InspectedModule>();
  const readSource = (file: string) => {
    if (!sources.has(file)) sources.set(file, read(file));
    return sources.get(file)!;
  };
  const readImports = (file: string) => {
    if (!imports.has(file)) imports.set(file, valueReferences(readSource(file)).map(reference => `import "${reference}";`).join("\n"));
    return imports.get(file)!;
  };
  const inspect = (file: string) => {
    if (!modules.has(file)) modules.set(file, inspectModule(file, readSource(file)));
    return modules.get(file)!;
  };
  const loadModule = (from: string, specifier: string) => {
    const target = resolveReference(from, specifier, files);
    return target ? inspect(target) : undefined;
  };
  const origins = moduleOrigins(files, inspect);
  const scanWrites = filesystemScan(files, readSource);
  const forbidden: Array<[string, RegExp]> = [
    ["role DDL", /\b(?:create|alter|drop)\s+(?:role|user)\b/i],
    ["role provisioning", /\b(?:provisionApplicationRole|provisionPurgeRole)\s*\(/],
    ["cluster role membership", /\b(?:grant|revoke)\s+(?:(?!\bon\b)[\w\s"$`,.{}-]){1,160}\s+(?:to|from)\s+/i],
    ["database DDL", /\b(?:create|drop|alter)\s+database\b|\brecreateVerificationDatabase\s*\(/i],
    ["subprocess", /\bchild_process\b|["'](?:execa|cross-spawn|shelljs)(?:\/[^"']*)?["']|(?<![\w.$])(?:spawn(?:Sync)?|exec(?:File)?(?:Sync)?|fork)\s*\(/],
    ["cluster-wide SQL", /\bpg_(?:terminate|cancel)_backend\s*\(|\balter\s+system\b|\b(?:create|drop)\s+tablespace\b/i],
    ["fixed database name", new RegExp(fixedDatabaseName.source + /|postgres(?:ql)?:\/\/[^\s"'`]+\/[a-z0-9_]+|\b(?:database|dbname)\s*:\s*["'`][a-z0-9_]+|\bwithDatabaseName\s*\(|\.(?:pathname|database)\s*=(?!=)/.source)],
    ["directory traversal", /\b(?:readdir(?:Sync)?|opendir(?:Sync)?|glob(?:Sync)?|readTree|walkDir(?:ectory)?|walkSync)\s*\(|\brecursive\s*:\s*true/],
  ];
  for (const file of groups.dbIsolated) {
    const say = (message: string) => problems.push(`${file}: ${message}`);
    if (seen.has(file)) say("listed more than once");
    seen.add(file);
    if (groups.parallel.includes(file)) say("also belongs to pure");
    if (performanceFiles.includes(file)) say("performance lane must remain serial");
    if (!/^src\/.*\.test\.ts$/.test(file)) say("not a unit test file");
    if (!files.has(file)) { say("does not exist"); continue; }
    // Only value imports execute: type-only imports cannot introduce effects.
    const closure = referenceClosure(file, files, readImports, (from, reference) => say(`cannot resolve ${reference} from ${from}`));
    for (const dependency of closure) {
      if (!inspected.has(dependency)) {
        const source = readSource(dependency);
        // Production metadata and redaction patterns may name roles/databases.
        // Fixed names are forbidden in tests/support; cluster effects are checked
        // throughout the executable graph, including application code.
        const support = supportFile(dependency);
        const effects = codeEffects(inspect(dependency), support, loadModule, origins, scanWrites.has(dependency));
        for (const [reason, pattern] of forbidden) {
          if (reason === "fixed database name" && !support) continue;
          if (pattern.test(source)) effects.add(reason);
        }
        inspected.set(dependency, effects);
      }
      for (const reason of inspected.get(dependency)!) say(`${reason} in ${dependency}`);
    }
  }
  return problems;
}

/** Opt-in serial groups must not acquire resources owned by the shared suite. */
export function serialGroupProblems(groups: UnitTestGroups, performanceFiles: readonly string[], files: ReadonlySet<string>, read: (file: string) => string): string[] {
  const problems: string[] = [];
  const seen = new Set([...groups.parallel, ...groups.dbIsolated]);
  const inspected = new Set<string>();
  const modules = new Map<string, InspectedModule>(), sources = new Map<string, string>();
  const readSource = (file: string) => {
    if (!sources.has(file)) sources.set(file, read(file));
    return sources.get(file)!;
  };
  const scanWrites = filesystemScan(files, readSource);
  const inspect = (file: string) => {
    if (!modules.has(file)) modules.set(file, inspectModule(file, readSource(file)));
    return modules.get(file)!;
  };
  const loadModule = (from: string, specifier: string) => {
    const target = resolveReference(from, specifier, files);
    return target ? inspect(target) : undefined;
  };
  const origins = moduleOrigins(files, inspect);
  const isDatabaseTarget = databaseTarget(files, origins);
  for (const [name, group] of Object.entries(groups.serialGroups ?? {})) {
    if (!serialGroupName.test(name)) problems.push(`${name}: invalid serial group name`);
    if (!["process", "cluster"].includes(group.resource)) problems.push(`${name}: unknown resource ${group.resource}`);
    if (!group.files.length) problems.push(`${name}: empty serial group`);
    let expectedFixtures: ReadonlySet<string> = new Set();
    if (group.resource === "process") {
      const refresh = `pnpm test:fixtures:refresh ${name}`;
      const expected = new Set(processFixtureFiles(group.files, files, read, message => problems.push(`${name}: ${message}; review isolation, then run ${refresh}`)));
      expectedFixtures = expected;
      for (const file of expected) {
        if (!files.has(file)) continue;
        const actual = fixtureFileDigest(read(file));
        const reviewed = group.fixtureRoots?.[file];
        if (!reviewed) problems.push(`${name}: unreviewed subprocess/filesystem fixture ${file}; sha256=${actual}; review isolation, then run ${refresh}`);
        else if (reviewed !== actual) problems.push(`${name}: fixture isolation review required for ${file}; sha256=${actual}; after reviewing isolation run ${refresh}`);
      }
      for (const file of Object.keys(group.fixtureRoots ?? {})) if (!expected.has(file)) problems.push(`${name}: fixture binding ${file} is not a derived source input; review isolation, then run ${refresh}`);
    }
    for (const file of group.files) {
      const say = (message: string) => problems.push(`${name}: ${file}: ${message}`);
      if (seen.has(file)) say("listed more than once or also belongs to another group");
      seen.add(file);
      if (performanceFiles.includes(file)) say("performance lane must remain shared serial");
      if (!/^src\/.*\.test\.ts$/.test(file)) say("not a unit test file");
      if (!files.has(file)) { say("does not exist"); continue; }
      const suppliers = destinationSuppliers(name, inspect);
      const closure = referenceClosure(file, files, readSource,
        (from, reference) => say(`cannot resolve ${reference} from ${from}`),
        (_source, dependency) => [
          ...serialImports(inspect(dependency), say, (specifier, node) => {
            const target = resolveReference(dependency, specifier, files);
            if (target) suppliers.record(dependency, target, node);
          }),
          ...spawnedScripts(inspect(dependency), name, group.resource, files, origins, expectedFixtures, say,
            (entry, node) => suppliers.record(dependency, entry, node))
            .map(entry => `./${posix.relative(posix.dirname(dependency), entry)}`),
        ]);
      for (const dependency of closure) {
        inspected.add(dependency);
        suppliers.check(dependency, say);
        const inspectedModule = inspect(dependency);
        const source = inspectedModule.tree.text;
        const support = supportFile(dependency);
        const reviewedCalls = reviewedConnectionCalls(inspectedModule.tree, name, inspectedModule.bindings, files, inspect);
        const reviewedLiterals = reviewedReleaseLiteralNodes(inspectedModule.tree, name);
        const effects = codeEffects(inspectedModule, support, loadModule, origins, true, { group: name, resource: group.resource, isDatabaseTarget, reviewedCalls, reviewedLiterals });
        for (const effect of effects) say(`${effect} in ${dependency}`);
        if (group.resource === "process") for (const match of source.matchAll(clusterSql)) {
          if ([...reviewedLiterals].some(node => node.getStart() <= match.index && node.end >= match.index + match[0].length)) continue;
          const { line } = inspectedModule.tree.getLineAndCharacterOfPosition(match.index);
          say(`cluster-wide SQL at line ${line + 1} in ${dependency}`);
        }
        if (group.resource === "process" && serialImports(inspectedModule, () => {}).some(reference => /^(?:pg|pg-.*|drizzle-orm)(?:\/|$)/.test(reference))) say(`database consumer in ${dependency}`);
      }
    }
  }
  // All unit projects can overlap the restore drill. Scan JS/TS helpers
  // regardless of whether the path literal is local or imported.
  for (const file of files) {
    if (/\.(?:sh|py)$/.test(file)) {
      const source = read(file);
      const line = source.split("\n").findIndex(text => text.includes(n9Variable));
      if (line >= 0) problems.push(`reserved environment ${n9Variable} at line ${line + 1} in ${file}`);
      continue;
    }
    if (inspected.has(file) || !executableScript.test(file)) continue;
    const source = readSource(file);
    if (!scanWrites.has(file) && !/\bprocess\b/.test(source)) continue;
    const candidate = inspect(file);
    for (const effect of codeEffects(candidate, false, loadModule, origins, scanWrites.has(file))) {
      if (effect.startsWith(sharedMemoryWrite) || /^(?:reserved environment |unresolved filesystem |missing filesystem )/.test(effect)) {
        problems.push(`${effect} in ${file}`);
      }
    }
  }
  return problems;
}

/** A failed group returns a nonzero result; all started work is awaited. */
export async function runBoundedGroups<T, R>(groups: readonly T[], concurrency: number, run: (group: T) => Promise<R>): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("Invalid unit group concurrency.");
  const results: R[] = new Array(groups.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, groups.length) }, async () => {
    while (next < groups.length) {
      const index = next++;
      results[index] = await run(groups[index]!);
    }
  }));
  return results;
}

export interface UnitGroupInvocation { name: string; projects: string[]; arguments: string[] }

/** Preserve the quiet F-19 lane even for a plain, unfiltered pnpm test. */
export function serialRunPlan(groups: UnitTestGroups, durationMs: Readonly<Record<string, number>>, performanceFiles: readonly string[], excluded: readonly string[]): { concurrent: UnitGroupInvocation[]; quiet: UnitGroupInvocation[]; skipped: string[] } {
  const cost = (files: readonly string[]) => files.reduce((sum, file) => sum + (durationMs[file] ?? 0), 0);
  const orderedGroups = Object.entries(groups.serialGroups ?? {}).sort((a, b) => cost(b[1].files) - cost(a[1].files));
  const excludePatterns = excluded.map(globToRegExp);
  const isExcluded = (file: string) => excludePatterns.some(pattern => pattern.test(file));
  const concurrent: UnitGroupInvocation[] = [
    { name: "serial", projects: ["serial"], arguments: performanceFiles.flatMap(file => ["--exclude", file]) },
  ];
  const skipped: string[] = [];
  for (const [name, group] of orderedGroups) {
    const project = `serial-${name}`;
    if (group.files.length > 0 && group.files.every(isExcluded)) skipped.push(project);
    else concurrent.push({ name: project, projects: [project], arguments: [] });
  }
  const budgets = performanceFiles.filter(file => !isExcluded(file));
  return {
    concurrent,
    quiet: budgets.length ? [{ name: "f19", projects: ["serial"], arguments: budgets }] : [],
    skipped,
  };
}

export interface GateUnitPlan {
  coreExcludes: string[];
  files: string[];
  groups: string[];
  recovery: boolean;
  performance: boolean;
}

export function selectedUnitRunPlan(
  selection: GateUnitPlan,
  groups: UnitTestGroups,
  files: ReadonlySet<string>,
  durationMs: Readonly<Record<string, number>>,
  performanceFiles: readonly string[],
  excluded: readonly string[],
) {
  const selectedGroups = new Set(selection.groups.map(name => {
    if (!Object.hasOwn(groups.serialGroups ?? {}, name)) throw new Error(`Unknown GATE_UNIT_PLAN group ${name}.`);
    return `serial-${name}`;
  }));
  const excludedPatterns = excluded.map(globToRegExp);
  const unavailable = (file: string) => excludedPatterns.some(pattern => pattern.test(file));
  const isUnitFile = (file: string) => /^src\/.*\.test\.ts$/.test(file);
  const coreExcludes = new Set(selection.coreExcludes);
  const targets = new Map<string, string[]>();
  for (const file of new Set(selection.files)) {
    if (!isUnitFile(file) || !files.has(file) || performanceFiles.includes(file)) {
      throw new Error(`Unknown GATE_UNIT_PLAN unit file ${file}.`);
    }
    if (unavailable(file)) continue;
    const project = unitTestGroup(file, groups);
    if (project === "pure" || project === "db-isolated" || project === "serial") {
      // Run selected files with the core of the same project, using one setup.
      coreExcludes.delete(file);
    } else if (!selectedGroups.has(project)) {
      const members = targets.get(project) ?? [];
      members.push(file);
      targets.set(project, members);
    }
  }

  const plannedFiles = (members: readonly string[]) => members.some(file => !coreExcludes.has(file) && !unavailable(file));
  const exclusions = (members: Iterable<string>) => [...members].flatMap(file => ["--exclude", file]);
  const parallel: UnitGroupInvocation | undefined = plannedFiles([...groups.parallel, ...groups.dbIsolated])
    ? { name: "parallel", projects: ["pure", "db-isolated"], arguments: exclusions(coreExcludes) }
    : undefined;
  const { concurrent, skipped } = serialRunPlan(groups, durationMs, [], excluded);
  const changes = concurrent.filter(group => selectedGroups.has(group.name));
  const performance = new Set(performanceFiles);
  const sharedFiles = [...files].filter(file => isUnitFile(file) && !performance.has(file) && unitTestGroup(file, groups) === "serial");
  if (plannedFiles(sharedFiles)) {
    changes.unshift({ name: "serial", projects: ["serial"], arguments: exclusions(new Set([...coreExcludes, ...performance])) });
  }
  for (const [project, members] of targets) {
    changes.push({ name: `files-${project}`, projects: [project], arguments: members });
  }
  return { parallel, concurrent: changes, quiet: [], skipped: skipped.filter(name => selectedGroups.has(name)) };
}

/** A stable measured order, or a seeded permutation for order-dependency runs. */
export function orderUnitFiles(files: readonly string[], durationMs: Readonly<Record<string, number>>, seed?: number): string[] {
  const rank = new Map(files.map(file => [file, seed === undefined ? "" : createHash("sha256").update(`${seed}:${file}`).digest("hex")]));
  return [...files].sort((a, b) => seed === undefined
    ? (durationMs[b] ?? 0) - (durationMs[a] ?? 0) || a.localeCompare(b)
    : rank.get(a)!.localeCompare(rank.get(b)!));
}
