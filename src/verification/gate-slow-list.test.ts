import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import gateMap from "../../config/gate/gate-map.json";
import { gateEntryClosure, localReferences, referenceClosure, repositoryInputClosure, serverReachProblems, valueReferences } from "./gate-slow-list";
import type { GateMap } from "./gate-tier";

const map = gateMap as GateMap;

function sourceFiles(prefix: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(prefix)) {
    const path = `${prefix}/${name}`;
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else files.push(path);
  }
  return files;
}

describe("localReferences", () => {
  it("finds static, re-export, dynamic and mocked module specifiers and literal repository paths", () => {
    const source = [
      'import { a } from "@/application/a";', 'import type { B } from "./b";', 'export * from "../c";',
      'const d = await import("@/domain/d");', 'vi.mock("./e", () => ({}));', 'import "pg";',
      'readFileSync("docs/operations/pilot/launch-checklist.md", "utf8");', 'const s = "scripts/ops/restore-drill.sh";',
      'import {\n  f,\n} from "./f";',
    ].join("\n");
    expect(localReferences(source).sort()).toEqual(["../c", "./b", "./e", "./f", "@/application/a", "@/domain/d", "docs/operations/pilot/launch-checklist.md", "pg", "scripts/ops/restore-drill.sh"].sort());
  });
});

describe("referenceClosure", () => {
  const files = new Set(["src/a.test.ts", "src/b.ts", "src/c/index.ts", "src/d.json", "docs/x.md", "src/e.tsx", "Dockerfile"]);
  const sources: Record<string, string> = {
    "src/a.test.ts": 'import "./b"; import "@/c"; import x from "./d.json"; import "vitest"; readFileSync("docs/x.md"); readFileSync("Dockerfile");',
    "src/b.ts": 'import "./a.test"; import "./e";', "src/c/index.ts": "", "src/e.tsx": "",
  };

  it("follows relative, alias, index, extension-less and literal references and ignores packages", () => {
    expect([...referenceClosure("src/a.test.ts", files, file => sources[file] ?? "")].sort()).toEqual(["Dockerfile", "docs/x.md", "src/a.test.ts", "src/b.ts", "src/c/index.ts", "src/d.json", "src/e.tsx"]);
  });
});

describe("valueReferences", () => {
  it("drops type-only imports and re-exports but keeps value imports, side-effect imports and inline type specifiers", () => {
    const source = 'import type { A } from "@/db/a";\nexport type { B } from "@/db/b";\nimport { type C, d } from "@/db/c";\nimport "@/db/e";\nimport f from "pg";';
    expect(valueReferences(source).sort()).toEqual(["@/db/c", "@/db/e", "pg"]);
  });
});

describe("serverReachProblems", () => {
  const tiny: GateMap = { specPattern: "tests/e2e/*.spec.ts", smokeSpecs: [], rules: [
    { pattern: "src/application/**", class: "full", reason: "services" }, { pattern: "src/db/**", class: "full", reason: "schema" },
    { pattern: "src/domain/**", class: "full", reason: "domain" }, { pattern: "src/features/**", class: "change", clientOnly: true, reason: "ui" },
  ] };
  const sources: Record<string, string> = {
    "src/features/ok.tsx": 'import type { Row } from "@/db/schema"; import { total } from "@/domain/total"; import "./helper";',
    "src/features/helper.ts": 'import { x } from "@/domain/total";',
    "src/features/page.tsx": 'import { getDatabase } from "@/db/client";',
    "src/features/via-domain.tsx": 'import { leak } from "@/domain/leak";',
    "src/features/action.ts": '"use server";\nexport async function save() {}',
    "src/features/node.ts": 'import { readFileSync } from "node:fs";',
    "src/features/driver.ts": 'import { Pool } from "pg";',
    "src/features/ok.test.ts": 'import { schema } from "@/application/schema";',
    "src/features/client.tsx": '"use client";\nimport { leak } from "@/domain/leak";',
    "src/features/client-direct.tsx": '"use client";\nimport { schema } from "@/application/schema";',
    "src/domain/total.ts": 'import type { Row } from "@/db/schema"; export const total = 1;',
    "src/domain/leak.ts": 'import { BaselineQueries } from "@/application/baseline-queries";',
    "src/db/schema.ts": "", "src/db/client.ts": "", "src/application/baseline-queries.ts": "", "src/application/schema.ts": "",
  };
  const files = new Set(Object.keys(sources));
  const problems = serverReachProblems(tiny, files, file => sources[file] ?? "");

  it("accepts type-only, pure-domain and fast-helper imports, a client module's indirect reach, and ignores unit test files", () => {
    for (const file of ["src/features/ok.tsx", "src/features/helper.ts", "src/features/ok.test.ts", "src/features/client.tsx"]) expect(problems.filter(problem => problem.startsWith(file))).toEqual([]);
  });

  it("rejects server-executing reach: database or services directly or through a full area, use server, Node built-ins and database drivers", () => {
    expect(problems).toEqual(expect.arrayContaining([
      expect.stringMatching(/^src\/features\/page\.tsx: .*src\/db\/client\.ts/),
      expect.stringMatching(/^src\/features\/via-domain\.tsx: .*src\/application\/baseline-queries\.ts/),
      expect.stringMatching(/^src\/features\/action\.ts: .*use server/),
      expect.stringMatching(/^src\/features\/node\.ts: .*node:fs/),
      expect.stringMatching(/^src\/features\/driver\.ts: .*pg/),
      expect.stringMatching(/^src\/features\/client-direct\.tsx: .*src\/application\/schema\.ts/),
    ]));
    expect(problems).toHaveLength(6);
  });
});

describe("serverReachProblems review counterexamples (static check of literal specifiers)", () => {
  const map: GateMap = { specPattern: "tests/e2e/*.spec.ts", smokeSpecs: [], rules: [
    { pattern: "src/db/**", class: "full", reason: "schema" }, { pattern: "src/shared/**", class: "full", reason: "shared" },
    { pattern: "src/app/**", class: "change", clientOnly: true, reason: "pages" }, { pattern: "src/features/**", class: "change", clientOnly: true, reason: "ui" },
  ] };
  const check = (sources: Record<string, string>) => serverReachProblems(map, new Set(Object.keys(sources)), file => sources[file] ?? "");

  it.each([
    ["an https import in a fast server page", 'import { get } from "https";', /https/],
    ["a node:-prefixed built-in outside any hand list", 'import { lookup } from "node:dns";', /node:dns/],
    ["a dynamic import with whitespace before the parenthesis", 'const { getDatabase } = await import ("@/db/client");', /src\/db\/client\.ts/],
    ["a require with whitespace before the parenthesis", 'const { Pool } = require ("pg");', /\bpg\b/],
  ])("flags %s", (_name, code, message) => {
    const problems = check({ "src/app/projects/example/page.tsx": code, "src/db/client.ts": "" });
    expect(problems).toEqual([expect.stringMatching(message)]);
  });

  it("flags a client component that imports a server action from outside the server areas", () => {
    const problems = check({
      "src/features/save-button.tsx": '"use client";\nimport { save } from "@/shared/actions";',
      "src/shared/actions.ts": '"use server";\nexport async function save() {}',
    });
    expect(problems).toEqual([expect.stringMatching(/^src\/features\/save-button\.tsx: .*src\/shared\/actions\.ts.*use server/)]);
  });

  it("allows an import whose specifiers are all inline type-only, but not a mixed one", () => {
    expect(check({ "src/app/page.tsx": 'import { type Pool, type PoolConfig } from "pg";\nexport { type Row } from "@/db/client";', "src/db/client.ts": "" })).toEqual([]);
    expect(check({ "src/app/page.tsx": 'import { type PoolConfig, Pool } from "pg";' })).toEqual([expect.stringMatching(/\bpg\b/)]);
  });
});

describe("the tracked client-only rules", () => {
  it("contain no file that executes server-side services, database access or server actions", () => {
    const files = new Set([...sourceFiles("src"), ...sourceFiles("scripts"), ...sourceFiles("tests"), ...sourceFiles("drizzle"), ...sourceFiles("config")]);
    expect(serverReachProblems(map, files, file => readFileSync(join(process.cwd(), file), "utf8"))).toEqual([]);
  });

  it("flags server-rendered pages if their client-boundary exceptions are removed", () => {
    const files = new Set([...sourceFiles("src"), ...sourceFiles("scripts"), ...sourceFiles("tests"), ...sourceFiles("drizzle"), ...sourceFiles("config")]);
    const pages = ["src/app/page.tsx", "src/app/projects/[projectId]/baselines/report/page.tsx"];
    const withoutPageRules = { ...map, rules: map.rules.filter(rule => !pages.includes(rule.pattern)) };
    const problems = serverReachProblems(withoutPageRules, files, file => readFileSync(join(process.cwd(), file), "utf8"));
    expect(problems).toEqual(expect.arrayContaining([expect.stringMatching(/^src\/app\/page\.tsx: .*src\/config\//), expect.stringMatching(/^src\/app\/projects\/\[projectId\]\/baselines\/report\/page\.tsx: .*src\/(application|db)\//)]));
  });
});

it("reports an unresolvable literal file read through an imported helper", () => {
  const entry = "src/probe.test.ts";
  const helper = "src/read-fixture.ts";
  const fixture = "config/missing.json";
  const sources = new Map([
    [entry, 'import "./read-fixture"; const example = \'readFileSync("config/example.json")\';'],
    [helper, `readFileSync("${fixture}", "utf8");`],
  ]);
  const unresolved: string[] = [];
  expect([...repositoryInputClosure(entry, new Set(sources.keys()), file => sources.get(file) ?? "", file => unresolved.push(file))].sort())
    .toEqual([entry, helper].sort());
  expect(unresolved).toEqual([fixture]);
});

it("follows shell and Python file inputs through launcher paths and cycles", () => {
  const entry = "src/script.test.ts";
  const shell = "tests/release/preflight.sh";
  const python = "scripts/dev/fixture.py";
  const child = "scripts/build-release-bundle.sh";
  const data = "config/fixture.json";
  const sources = new Map([
    [entry, `spawnSync("bash", ["${shell}"]);`],
    [shell, `python3 ${python}; cp "$root/${child}" "$fixture/"`],
    [python, `check("${shell}", "./${data}")`],
    [child, ""],
    [data, '"scripts/dev/not-a-dependency.sh"'],
    ["scripts/dev/not-a-dependency.sh", ""],
  ]);
  const closure = repositoryInputClosure(entry, new Set(sources.keys()), file => sources.get(file) ?? "");
  expect(closure).toEqual(new Set([entry, shell, python, child, data]));
});

it("filters the gate entry closure to reachable tooling and test support", () => {
  const sources = new Map([
    ["scripts/dev/verify.ts", 'import "@/application/service"; import "../../tests/feature.spec.ts";'],
    ["src/application/service.ts", 'import "./product"; import "@/verification/tool";'],
    ["src/application/product.ts", ""],
    ["src/verification/tool.ts", ""],
    ["tests/feature.spec.ts", ""],
    ["tests/vitest-global-setup.ts", 'import "./helper";'],
    ["tests/helper.ts", ""],
  ]);
  expect([...gateEntryClosure(new Set(sources.keys()), file => sources.get(file) ?? "")].sort()).toEqual([
    "scripts/dev/verify.ts", "src/verification/tool.ts", "tests/helper.ts", "tests/vitest-global-setup.ts",
  ]);
});
