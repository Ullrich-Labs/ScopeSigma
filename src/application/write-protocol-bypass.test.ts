import { readdirSync, readFileSync } from "node:fs";
import { getTableName, isTable } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { projectPurgeTables } from "@/shared/project-purge-tables";

// #269 / D-173 decision 5: project-scoped rows are written only through the project write
// protocol entry points (src/application/project-write-protocol.ts) or the baseline protocol,
// and by command handlers those entry points run inside their transaction.

/** Project rows the protocols own: every project-scoped table plus `projects`. Access grants have their own share-lock path. */
const protectedSqlNames = new Set<string>(["projects", ...projectPurgeTables.filter(table => table !== "project_access_grants")]);
/** The project sequence and replay receipt: written only by the entry-point module. */
const primitiveSqlNames = new Set(["projects", "project_mutation_requests"]);

const ENTRY_POINTS: Record<string, string> = {
  "src/application/project-write-protocol.ts": "runProjectWrite and runProjectBootstrap: lock, replay, sequence, receipt",
  "src/application/baseline-service.ts": "baseline protocol (AGENTS.md): locks the project and writes only baseline rows",
};
/** Modules whose writes run only inside a handler passed to an entry point. */
const HANDLER_MODULES: Record<string, string> = {
  "src/application/project-service.ts": "core commands via runProjectWrite; create via runProjectBootstrap",
  "src/application/planning-service.ts": "phase and estimate commands via runProjectMutation",
  "src/application/project-import-service.ts": "transfer import via runProjectBootstrap",
  "src/application/project-visibility-service.ts": "hide/show via runProjectWrite (ADR-049 projectUpdate)",
  "src/application/project-template-service.ts": "template flag via runProjectMutation",
  "src/application/project-template-copy.ts": "template contents inside the create bootstrap handler",
  "src/application/project-copy-write.ts": "copy rows inside COPY_SCOPE and the template bootstrap handler",
  "src/application/project-refresh-write.ts": "refresh rows inside the REFRESH_PROJECT handler",
  "src/application/scope-revision-batch.ts": "scope revisions and pointers inside the retirement and Jira effort handlers",
  "src/application/project-retirement-write.ts": "set-based subtree retirement inside the RETIRE_SCOPE_SUBTREE handler",
  "src/application/vocabulary-service.ts": "vocabulary revisions inside rename/retire, import and refresh handlers",
  "src/application/vocabulary-writes.ts": "vocabulary rows inside setup and core command handlers",
  "src/application/billing-package-service.ts": "billing package rows inside its create/revise/retire handlers via runProjectMutation (D-222)",
};

const tsNameToSql = new Map(Object.entries(schema).flatMap(([name, value]) => isTable(value) ? [[name, getTableName(value)] as const] : []));

interface ProtectedWrite { file: string; line: number; table: string; text: string; via: string }

function stripComments(source: string) {
  // Keep line numbers: blank block comments and whole-line comments.
  return source.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, " ")).replace(/^\s*\/\/.*$/gm, "");
}

const identifier = "[A-Za-z_$][\\w$]*";
/**
 * Finds writes to protected tables. `via` is the Drizzle receiver (`tx`, `database`, ...)
 * or `sql` for raw and interpolated SQL text.
 */
function findProtectedWrites(file: string, source: string, tables = protectedSqlNames): ProtectedWrite[] {
  const text = stripComments(source), found: ProtectedWrite[] = [];
  const add = (index: number, table: string | undefined, match: string, via: string) => {
    if (!table || !tables.has(table)) return;
    found.push({ file, line: text.slice(0, index).split("\n").length, table, text: match.replace(/\s+/g, " "), via });
  };
  for (const match of text.matchAll(new RegExp(`(?:(${identifier})\\s*)?\\.\\s*(?:insert|update|delete)\\(\\s*(?:${identifier}\\.)?(${identifier})\\s*\\)`, "g"))) {
    add(match.index, tsNameToSql.get(match[2]!), match[0], match[1] ?? "unknown");
  }
  for (const match of text.matchAll(/\b(?:insert\s+into|update|delete\s+from)\s+(?:only\s+)?(?:"?public"?\.)?"?([a-z_]+)"?/gi)) {
    add(match.index, match[1]!.toLowerCase(), match[0], "sql");
  }
  for (const match of text.matchAll(new RegExp(`\\b(?:insert\\s+into|update|delete\\s+from)\\s+\\$\\{\\s*(?:${identifier}\\.)?(${identifier})\\s*\\}`, "gi"))) {
    add(match.index, tsNameToSql.get(match[1]!), match[0], "sql");
  }
  return found;
}

const ALLOWED = { ...ENTRY_POINTS, ...HANDLER_MODULES };
const PROTOCOL_MODULE = "src/application/project-write-protocol.ts";
/** Handler modules may not open a transaction, take a protocol lock, or rebind `tx` to anything else. */
const HANDLER_FORBIDDEN = [/\.transaction\(/, /\blockProjectForWrite\b/, /\blockProjectCode\b/, /\b(?:const|let|var)\s+tx\b/, /\btx\s*=(?![=>])/, /\btx\s*:\s*ScopeSigmaDatabase\b/];

/**
 * The #269 policy for one source file. A protected write is admitted only when the file is an
 * entry point or handler module AND the write is a Drizzle builder on `tx` (the transaction an
 * entry point opened and passed in). Writes through `this.database`, `db` or raw SQL fail
 * everywhere; the sequence and receipt are written only by the protocol module.
 */
function protocolViolations(file: string, source: string): string[] {
  const writes = findProtectedWrites(file, source), allowed = file in ALLOWED;
  const violations = writes.flatMap(write => {
    const where = `${file}:${write.line} ${write.text}`;
    if (!allowed) return [`outside the protocol: ${where}`];
    if (write.via !== "tx") return [`not on the protocol transaction (${write.via}): ${where}`];
    if (primitiveSqlNames.has(write.table) && file !== PROTOCOL_MODULE) return [`sequence or receipt outside the protocol module: ${where}`];
    return [];
  });
  for (const [, receiver] of stripComments(source).matchAll(/\bawait\s+replaceScopeRevisions\(\s*([^,]+),/g)) {
    if (!(file in HANDLER_MODULES) || receiver?.trim() !== "tx") {
      violations.push(`scope revision replacement outside the protocol transaction: ${file}`);
    }
  }
  if (file in HANDLER_MODULES) {
    const text = stripComments(source);
    violations.push(...HANDLER_FORBIDDEN.filter(pattern => pattern.test(text)).map(pattern => `handler module ${file} matches ${pattern.source}`));
  }
  return violations;
}

function applicationSources() {
  return readdirSync("src", { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
    .map(entry => `${entry.parentPath}/${entry.name}`)
    .filter(file => !file.startsWith("src/verification/"))
    .sort();
}

describe("project write protocol bypass detection", () => {
  const sources = new Map(applicationSources().map(file => [file, readFileSync(file, "utf8")]));

  it("maps every protected table to a schema table", () => {
    const known = new Set<string>(tsNameToSql.values());
    expect([...protectedSqlNames].filter(table => !known.has(table))).toEqual([]);
  });

  it("admits project-scoped writes only on the protocol transaction in entry points and handler modules", () => {
    expect([...sources].flatMap(([file, source]) => protocolViolations(file, source))).toEqual([]);
    // Every allow-list entry still writes protected rows, so the list cannot go stale.
    expect(Object.keys(ALLOWED).filter(file => !findProtectedWrites(file, sources.get(file) ?? "").length)).toEqual([]);
  });

  it("rejects bypasses, including direct writes inside an allow-listed module", () => {
    const handler = "src/application/project-service.ts", entry = "src/application/baseline-service.ts";
    const cases: [string, string, boolean][] = [
      [handler, "await tx.insert(scopeItemRevisions).values(row);", false],
      [handler, "await this.database.insert(scopeItemRevisions).values(row);", true],
      [handler, "await this.database\n  .update(scopeItems)\n  .set({ currentRevisionId: id });", true],
      [handler, "await db.delete(estimates);", true],
      [handler, "const tx = this.database;\nawait tx.insert(scopeItemRevisions).values(row);", true],
      [handler, "await tx.execute(sql`insert into scope_item_revisions (id) values (${id})`);", true],
      [handler, "await tx.update(projects).set({ changeSequence: 9 });", true],
      [handler, "await tx.insert(projectMutationRequests).values(receipt);", true],
      [handler, "await this.database.transaction(async tx => tx.insert(scopeItemRevisions).values(row));", true],
      [entry, "await this.database.insert(baselines).values(row);", true],
      ["src/application/new-service.ts", "await tx.insert(scopeItemRevisions).values(row);", true],
      [handler, "await replaceScopeRevisions(tx, projectId, replacements);", false],
      [handler, "await replaceScopeRevisions(this.database, projectId, replacements);", true],
      ["src/application/new-service.ts", "await replaceScopeRevisions(tx, projectId, replacements);", true],
      [PROTOCOL_MODULE, "await tx.update(projects).set({ changeSequence: sequence });", false],
    ];
    expect(cases.map(([file, source]) => protocolViolations(file, source).length > 0)).toEqual(cases.map(([, , rejected]) => rejected));
    // Mutation check: one direct database write appended to a real handler module fails the policy.
    const real = sources.get(handler)!;
    expect(protocolViolations(handler, real)).toEqual([]);
    expect(protocolViolations(handler, `${real}\nexport async function bypass(database: ScopeSigmaDatabase) { await database.insert(scopeItemRevisions).values([]); }\n`))
      .toEqual([expect.stringMatching(/^not on the protocol transaction \(database\): src\/application\/project-service\.ts:\d+ database\.insert\(scopeItemRevisions\)$/)]);
  });

  it("detects each write form and ignores comments and unprotected tables", () => {
    const source = [
      "await tx.insert(t.scopeItemRevisions).values(rows);",
      "await tx\n  .update(projects)\n  .set({ changeSequence: 2 });",
      "await db.delete( estimates );",
      'await client.query("INSERT INTO public.tag_revisions (id) values ($1)");',
      "await tx.execute(sql`update ${schema.phases} set current_revision_id = null`);",
      "// tx.insert(changeSets) in a comment",
      "/* update scope_items set title = '' */",
      "await tx.insert(users).values(row); hash.update(text); map.delete(key);",
    ].join("\n");
    expect(findProtectedWrites("fixture.ts", source).map(write => [write.line, write.table, write.via])).toEqual([
      [1, "scope_item_revisions", "tx"], [2, "projects", "tx"], [5, "estimates", "db"], [6, "tag_revisions", "sql"], [7, "phases", "sql"],
    ]);
  });
});
