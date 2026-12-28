import { createHash } from "node:crypto";
import { posix } from "node:path";
import ts from "typescript";
import { staticPropertyName } from "./serial-group-syntax";
import { referenceClosure, valueReferences } from "./gate-slow-list";

export const fixtureFileDigest = (source: string): string => createHash("sha256").update(source).digest("hex");
const generated = (file: string) => /(?:^|\/)__pycache__\/[^/]+\.pyc$/.test(file);
const sourcePath = (value: string) => /^(?:scripts|tests|docs|config|drizzle|public|input)\//.test(value);
// These offline Python harnesses load repository inputs outside the JS/shell parser below.
const pythonFixtureInputs = new Map([
  ["scripts/dev/gate-shards-transport-test.py", [
    "scripts/dev/gate-shards.py",
    "scripts/dev/gate-process.mjs",
    "config/gate/cleanup-budget.py",
    "config/gate/shards.json",
    "src/verification/gate-evidence.json",
  ]],
  ["scripts/dev/wave/test_wave.py", [
    "scripts/dev/wave/wave",
    "scripts/gate-status.sh", // The real records-diff command runs against stub Git.
    "config/prstats.schema.json", // The policy file is read only as text by one assertion, not run, so it is not pinned.
  ]],
]);
const readerApis = new Set(["readFile", "readFileSync", "createReadStream", "copyFile", "copyFileSync", "cp", "cpSync", "readdir", "readdirSync", "opendir", "opendirSync", "stat", "statSync", "existsSync"]);
const writerApis = new Set(["write", "writeFile", "writeFileSync", "appendFile", "appendFileSync", "mkdir", "mkdirSync", "mkdtemp", "mkdtempSync", "copyFile", "copyFileSync", "cp", "cpSync", "rename", "renameSync", "rm", "rmSync", "unlink", "unlinkSync", "symlink", "symlinkSync"]);
export const subprocessApis: readonly string[] = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
export const literalShellWords = (command: string): string[] | undefined =>
  /^[\w./:= -]+$/.test(command) && command.trim() ? command.trim().split(/ +/) : undefined;

/** Literal source inputs, not generated fixture destinations or arbitrary strings. */
function scriptInputs(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const bindings = new Map<string, ts.Expression>();
  const readers = new Set(readerApis), processes = new Map(subprocessApis.map(name => [name, name])), writers = new Set(writerApis);
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) bindings.set(node.name.text, node.initializer);
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) for (const item of named.elements) {
        const imported = (item.propertyName ?? item.name).text;
        if (/^(?:node:)?fs(?:\/promises)?$/.test(node.moduleSpecifier.text)) {
          if (readerApis.has(imported)) readers.add(item.name.text);
          if (writerApis.has(imported)) writers.add(item.name.text);
        }
        if (/^(?:node:)?child_process$/.test(node.moduleSpecifier.text) && subprocessApis.includes(imported)) processes.set(item.name.text, imported);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(tree);
  const product = (parts: string[][], separator: string) => parts.reduce<string[]>((left, right) => left.flatMap(a => right.map(b => a ? `${a}${separator}${b}` : b)), [""]);
  const values = (node: ts.Expression, context: ts.Node, seen = new Set<string>()): string[] => {
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return values(node.expression, context, seen);
    if (ts.isConditionalExpression(node)) return [...values(node.whenTrue, context, seen), ...values(node.whenFalse, context, seen)];
    if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(item => ts.isSpreadElement(item) ? values(item.expression, context, seen) : values(item, context, seen));
    if (ts.isIdentifier(node)) {
      if (node.text === "__dirname") return [posix.dirname(file)];
      if (seen.has(node.text)) return [];
      const next = new Set(seen).add(node.text);
      // Resolve finite for-of copy lists in their lexical context (e.g. restore-drill).
      for (let parent: ts.Node | undefined = context; parent; parent = parent.parent) {
        if (!ts.isForOfStatement(parent) || !ts.isVariableDeclarationList(parent.initializer)) continue;
        if (parent.initializer.declarations.some(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === node.text)) return values(parent.expression, parent, next);
      }
      const binding = bindings.get(node.text);
      return binding ? values(binding, context, next) : [];
    }
    if (ts.isTemplateExpression(node)) {
      let result = [node.head.text];
      for (const span of node.templateSpans) result = result.flatMap(prefix => values(span.expression, context, seen).map(value => `${prefix}${value}${span.literal.text}`));
      return result;
    }
    if (ts.isNewExpression(node) && node.expression.getText(tree) === "URL" && node.arguments?.[1]?.getText(tree) === "import.meta.url") return values(node.arguments[0]!, context, seen).map(value => posix.join(posix.dirname(file), value));
    if (ts.isCallExpression(node)) {
      if (node.expression.getText(tree) === "process.cwd") return [""];
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(tree);
      if (name === "fileURLToPath" && node.arguments[0]) return values(node.arguments[0], context, seen);
      if (["resolve", "join"].includes(name)) return product(node.arguments.map(argument => values(argument, context, seen)), "/").map(value => posix.normalize(value));
      if (name === "dirname" && node.arguments[0]) return values(node.arguments[0], context, seen).map(value => posix.dirname(value));
    }
    return [];
  };
  const inputs: string[] = [];
  const callName = (expression: ts.Expression) => {
    if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
    if (ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression)) return expression.argumentExpression.text;
    return expression.getText(tree);
  };
  const visit = (node: ts.Node) => {
    // A literal passed to a custom helper is still an explicit fixture reference.
    // Exclude generated write destinations rather than hash-binding their originals.
    if (ts.isStringLiteralLike(node) && sourcePath(node.text) && posix.extname(node.text)) {
      if (ts.isNewExpression(node.parent) && node.parent.expression.getText(tree) === "Error") return;
      let destination = false;
      for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent) {
        if (!ts.isCallExpression(parent)) continue;
        const name = callName(parent.expression);
        if (["join", "resolve"].includes(name)) continue;
        destination = writers.has(name);
        break;
      }
      if (!destination) inputs.push(node.text);
    }
    if (ts.isCallExpression(node)) {
      const name = callName(node.expression);
      const operation = processes.get(name);
      if (readers.has(name) && node.arguments[0]) inputs.push(...values(node.arguments[0], node));
      if (operation && node.arguments[0]) {
        const shell = operation === "exec" || operation === "execSync";
        const second = node.arguments[1];
        const secondValue = second && (ts.isIdentifier(second) ? bindings.get(second.text) : second);
        const options = shell || (secondValue && ts.isObjectLiteralExpression(secondValue)) ? secondValue : node.arguments[2];
        const cwd = options && ts.isObjectLiteralExpression(options) ? [...options.properties].reverse().find(property =>
          property.name && staticPropertyName(property.name) === "cwd") : undefined;
        const directories = cwd && ts.isPropertyAssignment(cwd) ? values(cwd.initializer, node) : [""];
        const candidates = shell ? values(node.arguments[0], node).flatMap(command => literalShellWords(command) ?? [])
          : node.arguments.slice(0, 2).flatMap(argument => values(argument, node));
        for (const directory of directories.length ? directories : [""]) {
          for (const candidate of candidates) {
            if (!posix.isAbsolute(candidate) && (!directory || posix.extname(candidate))) inputs.push(posix.join(directory, candidate));
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return inputs;
}

/** Explicit repository-root shell inputs, including finite cp brace lists. */
function shellInputs(source: string): string[] {
  const inputs: string[] = [];
  const withoutLists = source.replace(/\$(?:root|\{root\})\/((?:scripts|tests|docs)\/[\w./-]*\/)['"]?\{([^{}]+)\}/g, (_all, directory: string, names: string) => {
    for (const name of names.split(",")) inputs.push(`${directory}${name}`);
    return "";
  });
  for (const match of withoutLists.matchAll(/\$(?:root|\{root\})\/((?:scripts|tests|docs)\/[\w./-]+\.[\w-]+)/g)) inputs.push(match[1]!);
  for (const match of source.matchAll(/^\s*#\s*shellcheck source=((?:scripts|tests)\/[\w./-]+)/gm)) inputs.push(match[1]!);
  return inputs;
}

function snapshotExcludedPaths(files: ReadonlySet<string>, read: (file: string) => string): ReadonlySet<string> {
  const manifest = "config/public-snapshot/exclude.txt";
  if (!files.has(manifest)) return new Set();
  return new Set(read(manifest).split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#") && !line.includes("*")));
}

/**
 * Exact inputs of the test's source-read/process boundaries and their fixture helpers.
 * Copied source directories expand to individual files; no directory is hash-bound.
 * Computed paths outside these finite forms still require isolation review/adaptation.
 */
export function processFixtureFiles(testFiles: readonly string[], files: ReadonlySet<string>, read: (file: string) => string, unresolved: (message: string) => void = () => {}): string[] {
  const inputs = new Set<string>();
  const testClosure = new Set<string>();
  const excluded = snapshotExcludedPaths(files, read);
  const imports = (file: string) => valueReferences(read(file)).map(reference => `import "${reference}";`).join("\n");
  for (const file of testFiles) {
    if (!files.has(file)) continue;
    for (const dependency of referenceClosure(file, files, imports, (from, reference) => unresolved(`cannot resolve ${reference} from ${from}`))) testClosure.add(dependency);
  }
  const add = (value: string, reviewedInput = false) => {
    const path = posix.normalize(value).replace(/^\.\//, "");
    if ((!sourcePath(path) && !reviewedInput) || testClosure.has(path)) return;
    if (files.has(path) || excluded.has(path)) { inputs.add(path); return; }
    const children = [...files].filter(file => file.startsWith(`${path}/`) && !generated(file));
    if (children.length) for (const file of children) inputs.add(file);
    else { inputs.add(path); unresolved(`missing fixture ${path}`); }
  };
  for (const file of testClosure) if (/\.[cm]?[jt]sx?$/.test(file)) for (const input of scriptInputs(file, read(file))) add(input);
  const inspected = new Set<string>();
  // Newly found source inputs may import/read more helpers; follow to a fixed point.
  while ([...inputs].some(file => !inspected.has(file))) for (const file of [...inputs]) {
    if (inspected.has(file)) continue;
    inspected.add(file);
    if (!files.has(file)) continue;
    const source = read(file);
    if (/\.[cm]?[jt]sx?$/.test(file)) {
      for (const dependency of referenceClosure(file, files, imports, (from, reference) => unresolved(`cannot resolve ${reference} from ${from}`))) if (!testClosure.has(dependency) && !generated(dependency)) inputs.add(dependency);
      for (const input of scriptInputs(file, source)) add(input);
    } else if (file.endsWith(".sh")) for (const input of shellInputs(source)) add(input);
    for (const input of pythonFixtureInputs.get(file) ?? []) add(input, true);
  }
  return [...inputs].sort();
}
