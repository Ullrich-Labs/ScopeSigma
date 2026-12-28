import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { pureCalculationDirectories } from "./pure-calculation-directories.mjs";

const args = process.argv.slice(2);
// Timing checks only read JSON and do not need the source analyser.
const ts = args[0] === "--timings" ? undefined : (await import("typescript")).default;
const readJson = file => JSON.parse(readFileSync(file, "utf8"));
const weakMatchers = new Set(["toContain", "toMatch"]);

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, child => walk(child, visit));
}

function propertyName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
}

function isExpect(expression) {
  if (propertyName(expression) === "expect") return true;
  return ts.isPropertyAccessExpression(expression) && ["soft", "poll", "element"].includes(expression.name.text)
    && propertyName(expression.expression) === "expect";
}

function matcher(call) {
  if (!ts.isPropertyAccessExpression(call.expression)) return;
  let receiver = call.expression.expression;
  while (ts.isPropertyAccessExpression(receiver)) receiver = receiver.expression;
  if (ts.isCallExpression(receiver) && isExpect(receiver.expression)) {
    return call.expression.name.text;
  }
}

function variables(node, bindings) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
    bindings.set(node.name.text, node.initializer);
  }
  if (ts.isFunctionDeclaration(node) && node.name) bindings.set(node.name.text, node);
}

function scopeBindings(node, callback, parameters) {
  const bindings = new Map();
  const scopes = [];
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent === callback || ts.isBlock(parent) || ts.isSourceFile(parent)) scopes.unshift(parent);
  }
  for (const scope of scopes) {
    if (scope === callback) {
      for (const [name, value] of parameters) bindings.set(name, value);
      continue;
    }
    for (const statement of scope.statements) {
      variables(statement, bindings);
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) variables(declaration, bindings);
      }
    }
  }
  return bindings;
}

function staticPath(node, file, bindings, seen = new Set()) {
  if (!node || seen.has(node)) return;
  if (typeof node === "string") return node;
  seen.add(node);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let path = node.head.text;
    for (const span of node.templateSpans) {
      const value = staticPath(span.expression, file, bindings, new Set(seen));
      if (value === undefined) return;
      path += value + span.literal.text;
    }
    return path;
  }
  if (ts.isIdentifier(node)) {
    if (node.text === "__dirname") return dirname(file);
    if (node.text === "__filename") return file;
    return staticPath(bindings.get(node.text), file, bindings, seen);
  }
  if (ts.isNewExpression(node) && propertyName(node.expression) === "URL"
    && node.arguments?.[1]?.getText() === "import.meta.url") {
    const part = staticPath(node.arguments[0], file, bindings, seen);
    if (part !== undefined) return resolve(dirname(file), part);
  }
  if (!ts.isCallExpression(node)) return;
  if (node.expression.getText() === "process.cwd") return process.cwd();
  const method = propertyName(node.expression);
  if (method === "fileURLToPath") return staticPath(node.arguments[0], file, bindings, seen);
  if (method === "join" || method === "resolve") {
    const parts = node.arguments.map(arg => staticPath(arg, file, bindings, new Set(seen)));
    if (parts.every(part => part !== undefined)) return (method === "join" ? join : resolve)(...parts);
  }
}

function readsRepoFile(node, file, bindings, readCalls) {
  if (!ts.isCallExpression(node) || !readCalls.has(propertyName(node.expression))) return false;
  const path = staticPath(node.arguments[0], file, bindings);
  if (!path) return false;
  const fromRoot = relative(process.cwd(), path);
  return fromRoot !== "" && !isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`)
    && existsSync(path);
}

function hasRepositoryRead(node, file, bindings, readCalls, active = new Set()) {
  let reads = false;
  walk(node, child => {
    if (reads || !ts.isCallExpression(child)) return;
    if (readsRepoFile(child, file, bindings, readCalls)) {
      reads = true;
      return;
    }
    if (!ts.isIdentifier(child.expression)) return;
    const helper = bindings.get(child.expression.text);
    if (!helper || active.has(helper)
      || !(ts.isArrowFunction(helper) || ts.isFunctionDeclaration(helper) || ts.isFunctionExpression(helper))
      || !helper.body) return;
    const locals = scopeBindings(helper);
    helper.parameters.forEach(({ name, initializer }, index) => {
      if (!ts.isIdentifier(name)) return;
      const argument = child.arguments[index];
      const value = argument
        ? staticPath(argument, file, bindings)
        : staticPath(initializer, file, locals);
      locals.set(name.text, value);
    });
    walk(helper.body, nested => variables(nested, locals));
    reads = hasRepositoryRead(helper.body, file, locals, readCalls, new Set(active).add(helper));
  });
  return reads;
}

function checkVersionLiterals(node, version, report) {
  walk(node, child => {
    if (ts.isStringLiteralLike(child) && child.text === version) report(child);
  });
}

function staticValue(node, bindings, seen = new Set()) {
  if (!node || seen.has(node)) return;
  seen.add(node);
  if (ts.isIdentifier(node) && bindings.has(node.text)) return staticValue(bindings.get(node.text), bindings, seen);
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return staticValue(node.expression, bindings, seen);
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const key = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
    if (ts.isPropertyAccessExpression(node) || ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) {
      const value = staticValue(node.expression, bindings, seen);
      return staticValue(member(value, key.text), bindings, seen);
    }
  }
  return node;
}

function member(value, key) {
  if (value && ts.isArrayLiteralExpression(value) && /^(0|[1-9]\d*)$/.test(key)
    && !value.elements.some(ts.isSpreadElement)) return value.elements[Number(key)];
  if (!value || !ts.isObjectLiteralExpression(value)) return;
  for (const property of [...value.properties].reverse()) {
    if (ts.isSpreadAssignment(property) || (property.name && ts.isComputedPropertyName(property.name))) return;
    if (property.name?.text !== key) continue;
    if (ts.isPropertyAssignment(property)) return property.initializer;
    if (ts.isShorthandPropertyAssignment(property)) return property.name;
    return;
  }
}

function tableArguments(table, bindings) {
  if (ts.isCallExpression(table)) {
    const rows = staticValue(table.arguments[0], bindings);
    if (!rows || !ts.isArrayLiteralExpression(rows) || rows.elements.some(ts.isSpreadElement)) return [];
    const values = rows.elements.map(row => staticValue(row, bindings));
    if (values.every(value => value && ts.isArrayLiteralExpression(value))) {
      return values.filter(value => !value.elements.some(ts.isSpreadElement)).map(value => value.elements);
    }
    return values.map(value => [value]);
  }
  if (!ts.isTemplateExpression(table.template)) return [];
  const { head, templateSpans } = table.template;
  // Vitest takes the header from the joined template strings, then fills rows
  // from the interpolated expressions in column order.
  const text = head.text + templateSpans.map(span => span.literal.text).join("");
  const columns = text.trim().replace(/ /g, "").split("\n")[0].split("|");
  const args = [];
  for (let offset = 0; offset + columns.length <= templateSpans.length; offset += columns.length) {
    args.push([ts.factory.createObjectLiteralExpression(columns.map((column, index) =>
      ts.factory.createPropertyAssignment(ts.factory.createStringLiteral(column), templateSpans[offset + index].expression)))]);
  }
  return args;
}

function bindParameter(name, value, bindings) {
  if (ts.isIdentifier(name)) {
    bindings.set(name.text, value);
    return;
  }
  name.elements.forEach((element, index) => {
    if (!ts.isBindingElement(element) || element.dotDotDotToken) return;
    const key = ts.isArrayBindingPattern(name) ? String(index) : (element.propertyName ?? element.name).text;
    bindParameter(element.name, member(value, key) ?? element.initializer, bindings);
  });
}

function checkExpectedValue(node, bindings, version, report, seen = new Set()) {
  const value = staticValue(node, bindings);
  if (!value || seen.has(value)) return;
  seen.add(value);
  if (ts.isStringLiteralLike(value) && value.text === version) report(value);
  if (ts.isObjectLiteralExpression(value)) {
    for (const property of value.properties) {
      if (ts.isPropertyAssignment(property)) checkExpectedValue(property.initializer, bindings, version, report, seen);
      if (ts.isShorthandPropertyAssignment(property)) checkExpectedValue(property.name, bindings, version, report, seen);
    }
  }
  if (ts.isArrayLiteralExpression(value)) {
    for (const element of value.elements) checkExpectedValue(element, bindings, version, report, seen);
  }
}

function checkTableVersions(table, callback, bindings, version, report) {
  const matchers = [];
  walk(callback, child => {
    if (ts.isCallExpression(child) && matcher(child)) matchers.push(child);
  });
  for (const args of tableArguments(table, bindings)) {
    const parameters = new Map();
    callback.parameters.forEach(({ name, dotDotDotToken }, index) => {
      if (!dotDotDotToken) bindParameter(name, staticValue(args[index], bindings), parameters);
    });
    for (const assertion of matchers) {
      const locals = scopeBindings(assertion, callback, parameters);
      for (const arg of assertion.arguments) checkExpectedValue(arg, locals, version, report);
    }
  }
}

function namesSafetyContract(text) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if ((token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia)
      && /\bSafety contract:\s*\w/i.test(scanner.getTokenText())) return true;
  }
  return false;
}

function checkSources(report, baseline, version) {
  const suites = Map.groupBy(report, test => relative(process.cwd(), test.file));
  const problems = [];
  for (const [file, tests] of suites) {
    const posixFile = file.split(sep).join("/");
    const pureCalculation = posixFile === "src/domain/decimal.test.ts"
      || pureCalculationDirectories.some(directory => posixFile.startsWith(`src/domain/${directory}/`));
    const text = readFileSync(file, "utf8");
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const readCalls = new Set(["readFile", "readFileSync", "createReadStream"]);
    for (const statement of tree.statements) {
      if (ts.isImportDeclaration(statement) && /^(?:node:)?fs(?:\/promises)?$/.test(statement.moduleSpecifier.text)) {
        const imports = statement.importClause?.namedBindings;
        if (imports && ts.isNamedImports(imports)) {
          for (const { name, propertyName } of imports.elements) {
            if (propertyName && readCalls.has(propertyName.text)) readCalls.add(name.text);
          }
        }
      }
    }
    const byLine = Map.groupBy(tests, test => test.location?.line);
    const repeatedVersions = new Set();
    const noteVersionLiteral = node => repeatedVersions.add(tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1);
    walk(tree, node => {
      if (!ts.isCallExpression(node)) return;
      if (matcher(node)) {
        for (const arg of node.arguments) checkVersionLiterals(arg, version, noteVersionLiteral);
      }
      // Vitest reports the invocation after the table. For tagged templates,
      // the transformed call can map to a later line in the registration.
      const target = node.expression;
      const table = (ts.isCallExpression(target) && propertyName(target.expression) === "each")
        || (ts.isTaggedTemplateExpression(target) && propertyName(target.tag) === "each") ? target : undefined;
      const location = table ? node.arguments.pos : node.getStart(tree);
      let line = tree.getLineAndCharacterOfPosition(location).line + 1;
      if (table && ts.isTaggedTemplateExpression(table)) {
        const lastLine = tree.getLineAndCharacterOfPosition(node.end - 1).line + 1;
        while (line < lastLine && !byLine.has(line)) line++;
      }
      const cases = byLine.get(line);
      if (!cases) return;
      const callback = node.arguments.find(arg => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg));
      if (!callback) return;
      const bindings = scopeBindings(node);
      if (table) checkTableVersions(table, callback, bindings, version, noteVersionLiteral);
      if (namesSafetyContract(node.getFullText(tree))) return;
      const matchers = [];
      walk(callback, child => {
        variables(child, bindings);
        const name = ts.isCallExpression(child) && matcher(child);
        if (name) matchers.push(name);
      });
      if (!matchers.length || !matchers.every(name => weakMatchers.has(name))) return;
      let reads = hasRepositoryRead(callback, file, bindings, readCalls);
      walk(callback, child => {
        if (!reads && ts.isIdentifier(child)) {
          const value = bindings.get(child.text);
          if (value && hasRepositoryRead(value, file, bindings, readCalls)) reads = true;
        }
      });
      if (!reads) return;
      for (const { name } of cases) {
        if (!baseline.weakFileReads?.[file]?.includes(name)) {
          const message = `${file}: ${name}: name the Safety contract in a comment for text-only repository assertions.`;
          if (pureCalculation) problems.push(message);
          else console.warn(`Test budget advisory: ${message}`);
        }
      }
      byLine.delete(line);
    });
    for (const line of repeatedVersions) problems.push(`${file}:${line}: expected literal ${version} repeats package.json version.`);
  }
  if (problems.length) throw new Error(problems.join("\n"));
}

function timing(durationMs, baselineMs) {
  const warningAtMs = Math.max(baselineMs * 2, baselineMs + 3000);
  return { durationMs, baselineMs, warningAtMs, flagged: durationMs > warningAtMs };
}

function checkTimings(report, { referenceUnitDurationMs, defaultCaseDurationMs = 2000, byFile = {} }) {
  if (!Array.isArray(report.testResults)) throw new Error("Invalid Vitest timing report.");
  const cases = [];
  for (const suite of report.testResults) {
    const file = relative(process.cwd(), suite.name).split(sep).join("/");
    const rules = (Object.hasOwn(byFile, file) ? byFile[file] : []).map(({ pattern, baselineDurationMs }) => ({
      title: new RegExp(`^(?:${pattern})$`, "u"), baselineDurationMs,
    }));
    for (const test of suite.assertionResults ?? []) {
      if (!Number.isFinite(test.duration)) continue;
      const baselines = rules.filter(rule => rule.title.test(test.title)).map(rule => rule.baselineDurationMs);
      const baseline = baselines.length ? Math.max(...baselines) : defaultCaseDurationMs;
      cases.push({ file, name: test.fullName, ...timing(test.duration, baseline) });
    }
  }
  const unit = Number.isFinite(report.durationMs) && Number.isFinite(referenceUnitDurationMs)
    ? timing(report.durationMs, referenceUnitDurationMs) : null;
  return { unit, cases };
}

function collectCases(changedFiles) {
  const directory = mkdtempSync(join(tmpdir(), "test-budget-"));
  try {
    const report = join(directory, "vitest.json");
    // A suite constructs its purge URL at import time. Listing only needs
    // syntactically valid values, so keep the command usable outside Compose.
    const env = {
      TEST_DATABASE_URL: "postgresql://inventory:inventory@127.0.0.1:1/inventory",
      PURGE_DB_USER: "inventory",
      PURGE_DB_PASSWORD: "inventory",
      ...process.env,
    };
    const vitest = spawnSync(process.execPath, [
      "node_modules/vitest/vitest.mjs", "list", "--config", "config/vitest.inventory.config.ts",
      "--includeTaskLocation", "--json", report,
      ...(changedFiles ? ["--passWithNoTests", ...changedFiles] : []),
    ], { env, stdio: "inherit" });
    if (vitest.error) throw vitest.error;
    if (vitest.status !== 0 || !existsSync(report)) {
      throw Object.assign(new Error("Vitest could not collect its test cases."), {
        exitCode: vitest.signal === "SIGKILL" || vitest.status === 137 ? 137 : 1,
      });
    }
    return readJson(report);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function main(args) {
  const changedFiles = args[0] === "--changed-files" ? [...new Set(args.slice(1))] : undefined;
  const [budgetArg, reportPath, baselinePath, timingsPath = "reports/private/test-timings.json"] = changedFiles ? [] : args;
  if (budgetArg === "--timings") {
    if (!reportPath) throw new Error("Usage: check-test-budget.mjs --timings <Vitest JSON report|-> [baseline] [timings report]");
    const report = readJson(reportPath === "-" ? 0 : reportPath);
    const timings = checkTimings(report, readJson(baselinePath ?? "config/gate/test-budget-timings.json"));
    mkdirSync(dirname(timingsPath), { recursive: true });
    writeFileSync(timingsPath, JSON.stringify(timings, null, 2) + "\n");
    if (timings.unit?.flagged) {
      console.warn(`Unit timing advisory: whole run took ${timings.unit.durationMs} ms (baseline ${timings.unit.baselineMs} ms).`);
    }
    for (const row of timings.cases.filter(row => row.flagged)) {
      console.warn(`Unit timing advisory: ${row.file}: ${row.name} took ${Math.round(row.durationMs)} ms (baseline ${row.baselineMs} ms).`);
    }
    return;
  }
  const budget = Number(budgetArg ?? process.env.TEST_CASE_BUDGET ?? "10");
  if (![10, 25].includes(budget)) {
    throw new Error("Usage: pnpm test:budget [10|25] [Vitest JSON collection] [baseline]");
  }
  const baseline = readJson(baselinePath ?? "config/gate/test-budget.json");
  const report = reportPath ? readJson(reportPath) : changedFiles?.length === 0 ? [] : collectCases(changedFiles);
  if (!Array.isArray(report) || (!changedFiles && report.length === 0) || !Number.isSafeInteger(baseline.cases) || baseline.cases < 0) {
    throw new Error("Invalid Vitest collection or case baseline.");
  }
  // Vitest's path filters match substrings. Apply the rules to exact paths only.
  const selected = changedFiles ? report.filter(test => changedFiles.includes(relative(process.cwd(), test.file).split(sep).join("/"))) : report;
  checkSources(selected, baseline, readJson("package.json").version);
  // The case count is information only (D-196): the 10/25 new-test budgets are reviewer guidance.
  console.log(`Test cases: ${selected.length}.`);
  if (changedFiles) console.log(`Test files: ${new Set(selected.map(test => test.file)).size}.`);
}

try {
  main(args);
} catch (error) {
  console.error(`Test budget: ${error.message}`);
  process.exitCode = error.exitCode ?? 1;
}
