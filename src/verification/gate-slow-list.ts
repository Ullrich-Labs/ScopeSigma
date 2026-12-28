import { builtinModules } from "node:module";
import { posix } from "node:path";
import ts from "typescript";
import { classifyPath, gateRuleForPath, globToRegExp, isGateDependencyPath, isTestSupportPath, type GateMap } from "./gate-tier";

const LITERAL_ROOTS = "src|scripts|tests|drizzle|docs|config|public|input";
const REPOSITORY_ROOT_FILE = /^(?:Dockerfile(?:\.[\w.-]+)?|[\w.-]+\.[\w-]+)$/;
const REFERENCE_PATTERNS = [
  /\b(?:import|export)\s[^"'`;]*?\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\bvi\.mock\(\s*["']([^"']+)["']/g,
  new RegExp(`["'\`](?:\\./)?((?:${LITERAL_ROOTS})/[^"'\`$\\s]+)["'\`]`, "g"),
];
const REPOSITORY_PATH = new RegExp(`^(?:${LITERAL_ROOTS})/`);
const ROOT_LITERALS = /["'`]([\w.-]+)["'`]/g;
const SCRIPT_FILE = /\.(?:sh|py)$/;
const SCRIPT_PATH = new RegExp(`(?<![\\w./-])(?:\\./)?((?:${LITERAL_ROOTS})/[\\w./-]+)|(?:\\$[\\w]+|\\$\\{[\\w]+\\})/((?:${LITERAL_ROOTS})/[\\w./-]+)`, "g");
const PARSED = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const MODULE_PATTERNS = REFERENCE_PATTERNS.slice(0, 5);
const LITERAL_PATH_PATTERN = REFERENCE_PATTERNS[5]!;
const TYPE_ONLY = /^(?:import|export)\s+type\s/;
const NAMED_ONLY = /^(?:import|export)\s*\{([^}]*)\}\s*from\b/;

/** `import type …`, or named specifiers that are all inline `type` ones (erased at build time). */
function isTypeOnly(statement: string): boolean {
  if (TYPE_ONLY.test(statement)) return true;
  const named = NAMED_ONLY.exec(statement)?.[1]?.split(",").map(part => part.trim()).filter(Boolean);
  return Boolean(named?.length && named.every(part => /^type\s/.test(part)));
}

/**
 * Areas whose code executes server-side services, database access or process-level
 * configuration. A client-only file must not reach them through value imports.
 */
export const SERVER_AREAS = ["src/application/**", "src/db/**", "src/config/**", "src/identity/**", "src/app/api/**", "scripts/**", "drizzle/**", "tests/**"];
const NODE_BUILTINS = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
const SERVER_PACKAGE = /^(?:pg|pg-.*|drizzle-orm|drizzle-orm\/.*|drizzle-kit|server-only)$/;
const isServerPackage = (specifier: string) => NODE_BUILTINS.has(specifier) || specifier.startsWith("node:") || SERVER_PACKAGE.test(specifier);
const USE_SERVER = /^\s*["']use server["']/m;

/** Module specifiers that survive compilation: type-only imports and re-exports are dropped. */
export function valueReferences(source: string): string[] {
  const found = new Set<string>();
  for (const pattern of MODULE_PATTERNS) for (const match of source.matchAll(pattern)) if (!isTypeOnly(match[0])) found.add(match[1]!);
  return [...found];
}

/** Module specifiers and literal repository paths named in one source file. */
export function localReferences(source: string): string[] {
  const found = new Set<string>();
  for (const pattern of REFERENCE_PATTERNS) for (const match of source.matchAll(pattern)) found.add(match[1]!);
  for (const literal of repositoryLiterals(source)) found.add(literal);
  return [...found];
}

function repositoryLiterals(source: string): Set<string> {
  return new Set([
    ...[...source.matchAll(LITERAL_PATH_PATTERN)].map(match => match[1]!),
    ...[...source.matchAll(ROOT_LITERALS)].map(match => match[1]!).filter(literal => REPOSITORY_ROOT_FILE.test(literal)),
  ]);
}

function moduleReferences(source: string): string[] {
  return MODULE_PATTERNS.flatMap(pattern => [...source.matchAll(pattern)].map(match => match[1]!));
}

const READ_INPUT_API = /^(?:readFile(?:Sync)?|createReadStream)$/;

function literalFileReads(source: string, file: string): string[] {
  if (!/\b(?:readFile|createReadStream)/.test(source)) return [];
  const paths: string[] = [];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const command = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
      const [input] = node.arguments;
      if (ts.isIdentifier(command) && READ_INPUT_API.test(command.text) && input && ts.isStringLiteralLike(input)) {
        const path = input.text.replace(/^\.\//, "");
        if (REPOSITORY_PATH.test(path) || REPOSITORY_ROOT_FILE.test(path)) paths.push(path);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return paths;
}

/**
 * Follow imports and literal file inputs. Shell and Python inputs can invoke
 * other repository files. Other literal inputs are leaves.
 */
export function repositoryInputClosure(
  start: string, files: ReadonlySet<string>, read: (file: string) => string,
  onMissingLiteral?: (file: string) => void,
  followScripts = true,
): Set<string> {
  const closure = referenceClosure(start, files, read, undefined, moduleReferences);
  const modules = [...closure].filter(file => PARSED.test(file));
  for (const file of modules) {
    const source = read(file);
    for (const literal of repositoryLiterals(source)) {
      if (files.has(literal)) closure.add(literal);
    }
    if (onMissingLiteral) {
      for (const literal of literalFileReads(source, file)) {
        if (!files.has(literal)) onMissingLiteral(literal);
      }
    }
  }
  if (followScripts) {
    const scripts = [...closure].filter(file => SCRIPT_FILE.test(file));
    for (const script of scripts) {
      const source = read(script);
      const literals = new Set(repositoryLiterals(source));
      for (const match of source.matchAll(SCRIPT_PATH)) literals.add(match[1] ?? match[2]!);
      for (const literal of literals) {
        if (!files.has(literal) || closure.has(literal)) continue;
        closure.add(literal);
        if (SCRIPT_FILE.test(literal)) scripts.push(literal);
      }
    }
  }
  return closure;
}

/** Repository path for a reference, `null` for a package, `undefined` for an unresolvable local reference. */
export function resolveReference(from: string, specifier: string, files: ReadonlySet<string>): string | null | undefined {
  let base: string;
  if (specifier.startsWith("@/")) base = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith("./") || specifier.startsWith("../")) base = posix.normalize(posix.join(posix.dirname(from), specifier));
  else if (REPOSITORY_PATH.test(specifier)) return files.has(specifier) ? specifier : null; // a string that is not a file path
  else return REPOSITORY_ROOT_FILE.test(specifier) && files.has(specifier) ? specifier : null;
  const candidates = [base, ...[".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"].map(extension => base + extension), `${base}/index.ts`, `${base}/index.tsx`, base.replace(/\.([cm]?)js$/, ".$1ts")];
  return candidates.find(candidate => files.has(candidate));
}

/** Every repository file reachable from `start` through local imports and literal paths, `start` included. */
export function referenceClosure(
  start: string,
  files: ReadonlySet<string>,
  read: (file: string) => string,
  onUnresolved: (from: string, specifier: string) => void = () => {},
  references: (source: string, file: string) => readonly string[] = localReferences,
  canFollow: (file: string) => boolean = file => PARSED.test(file),
): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (!canFollow(file)) continue;
    for (const specifier of references(read(file), file)) {
      const resolved = resolveReference(file, specifier, files);
      if (resolved === undefined) onUnresolved(file, specifier);
      else if (resolved !== null && !seen.has(resolved)) { seen.add(resolved); queue.push(resolved); }
    }
  }
  return seen;
}

/**
 * Client boundary guard (D-148). For every client-only source file except unit tests:
 * - no "use server" directive, no value import of a server-only package or a server area;
 * - when it has no "use client" directive (it may run as or inside a server component), the
 *   same holds for everything it reaches through value imports, followed transitively through
 *   every repository module, so a server module cannot launder a database call.
 * A "use client" module's graph is bundled for the browser, where database drivers and Node
 * built-ins cannot run (the change gate's build fails on them); its indirect reach is not
 * followed, but every module a client-only file imports directly, of any class, must not carry
 * "use server" (a server action is a valid client reference). Type-only imports, including
 * imports whose specifiers are all inline `type`, are erased at build time and never count.
 * Static check of literal module specifiers only: a computed specifier is not seen.
 */
export function serverReachProblems(map: GateMap, files: ReadonlySet<string>, read: (file: string) => string): string[] {
  const server = SERVER_AREAS.map(globToRegExp);
  const isServer = (file: string) => server.some(regex => regex.test(file));
  const problems = new Set<string>();
  const starts = [...files].filter(file => file.startsWith("src/") && PARSED.test(file) && !/\.test\.[cm]?[jt]sx?$/.test(file) && gateRuleForPath(file, map)?.clientOnly).sort();
  for (const start of starts) {
    const followAll = !/^\s*["']use client["']/m.test(read(start));
    const seen = new Set<string>([start]);
    const queue: Array<{ file: string; via: string }> = [{ file: start, via: start }];
    while (queue.length > 0) {
      const { file, via } = queue.shift()!;
      const source = read(file);
      if (USE_SERVER.test(source)) problems.add(`${start}: "use server" directive in ${file}`);
      for (const specifier of valueReferences(source)) {
        const resolved = resolveReference(file, specifier, files);
        if (resolved === null && isServerPackage(specifier)) problems.add(`${start}: imports server-only package ${specifier} (in ${file})`);
        // A directly imported module of any class carrying "use server" is a server action,
        // also behind a client boundary.
        if (resolved && file === start && PARSED.test(resolved) && USE_SERVER.test(read(resolved))) problems.add(`${start}: imports ${resolved}, a "use server" module`);
        if (!resolved || seen.has(resolved)) continue;
        seen.add(resolved);
        if (isServer(resolved)) problems.add(`${start}: reaches ${resolved}, a server-executing area, via ${via === file ? file : `${via} -> ${file}`}`);
        else if (followAll && PARSED.test(resolved)) queue.push({ file: resolved, via: file === start ? start : via });
        else if (!followAll && PARSED.test(resolved) && gateRuleForPath(resolved, map)?.clientOnly) queue.push({ file: resolved, via: file === start ? start : via });
      }
    }
  }
  return [...problems];
}

const GATE_ENTRY_POINTS = [
  "scripts/gate.sh", "scripts/dev/gate.mjs", "scripts/dev/verify-tiered.ts", "scripts/dev/verify.ts",
  "scripts/dev/run-unit-tests.ts", "scripts/dev/unit-test-runner.ts", "scripts/dev/gate-shards.py", "package.json",
];
const GATE_CONFIGS = /^config\/(?:playwright(?:\.gate)?|vitest(?:-f19|\.recovery)?)\.config\.[cm]?ts$/;
const GLOBAL_SETUP = /^tests\/.*global-setup\.[cm]?ts$/;
const GATE_PACKAGE_COMMANDS = [
  "verify:tiered", "verify", "lint", "typecheck", "test:budget", "test", "build",
  "test:e2e:gate", "test:recovery", "db:check", "db:migrate:clean",
];

function gatePackageScripts(source: string): string {
  const scripts = (JSON.parse(source) as { scripts?: Record<string, string> }).scripts ?? {};
  const pending = new Set(GATE_PACKAGE_COMMANDS);
  const selected: string[] = [];
  for (const name of pending) {
    const command = scripts[name];
    if (!command) continue;
    selected.push(command);
    for (const match of command.matchAll(/\bpnpm\s+([\w:-]+)/g)) pending.add(match[1]!);
  }
  return selected.join("\n");
}


/** Follow entry-point references to gate tooling and test support. */
export function gateEntryClosure(files: ReadonlySet<string>, read: (file: string) => string): Set<string> {
  const closure = new Set<string>();
  const callsScripts = (file: string) => file.endsWith(".sh") || file === "scripts/dev/gate-shards.py" || file === "package.json";
  const references = (source: string, file: string) => {
    if (callsScripts(file)) {
      const commands = file === "package.json" ? gatePackageScripts(source) : source;
      return [...commands.matchAll(/\b(?:scripts|config)\/[\w./-]+\.(?:sh|mjs|py|ts|json)\b/g)].map(match => match[0]);
    }
    const entrypointCalls = [...source.matchAll(/\[\s*["'](scripts\/[^"'$\s]+)["']/g)].map(match => match[1]!);
    return [...moduleReferences(source), ...entrypointCalls];
  };
  const entries = [...GATE_ENTRY_POINTS, ...[...files].filter(file => GATE_CONFIGS.test(file) || GLOBAL_SETUP.test(file))];
  for (const entry of entries) {
    if (!files.has(entry)) continue;
    for (const file of referenceClosure(entry, files, read, undefined, references, file => PARSED.test(file) || callsScripts(file))) {
      if (isGateDependencyPath(file)) closure.add(file);
    }
  }
  return closure;
}

export function gateFullClassProblems(map: GateMap, files: ReadonlySet<string>, read: (file: string) => string): string[] {
  const full = gateEntryClosure(files, read);
  for (const file of files) {
    if (isTestSupportPath(file)) full.add(file);
  }
  return [...full].sort().flatMap(file => classifyPath(file, map).class === "full"
    ? [] : [`${file}: gate dependency or test support must be class full`]);
}
