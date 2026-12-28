import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { releaseBuildInputProblems } from "./release-build-inputs";

const fixtures: string[] = [];
afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(source: string, extra: Record<string, string> = {}, entry = "src/entry.ts") {
  const root = mkdtempSync(join(tmpdir(), "release-build-inputs-"));
  fixtures.push(root);
  const files = {
    "tsconfig.json": JSON.stringify({ compilerOptions: {
      module: "esnext", moduleResolution: "bundler", resolveJsonModule: true,
      paths: { "@/*": ["./src/*"] },
    } }),
    [entry]: source,
    "src/fixtures/excluded.ts": "export const value = 1; export type Value = number;",
    ...extra,
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  return root;
}

function contextFiles(root: string, snapshot = !existsSync(join(root, ".git"))) {
  const env = { ...process.env };
  if (snapshot) {
    // The quality image deliberately has no .git. Give Git a disposable empty
    // index, keeping the actual source tree and its ignore rules untouched.
    const metadata = mkdtempSync(join(tmpdir(), "release-context-index-"));
    fixtures.push(metadata);
    execFileSync("git", ["init", "--bare", "--quiet", metadata]);
    env.GIT_DIR = metadata;
    env.GIT_WORK_TREE = root;
  }
  return execFileSync("bash", ["scripts/build-release-bundle.sh", "--list-context"], { cwd: root, env, encoding: "utf8" })
    .split("\0").filter(Boolean);
}

describe("release build input closure", () => {
  it.each([
    ["alias", 'import { value } from "@/fixtures/excluded";'],
    ["relative", 'import { value } from "./fixtures/excluded";'],
    [".js substitution", 'import { value } from "./fixtures/excluded.js";'],
    ["same-line side-effect", 'export {}; import "@/fixtures/excluded";'],
    ["intervening comment", 'import /* example */ "@/fixtures/excluded";'],
    ["comment after from", 'import { value } from /* example */ "@/fixtures/excluded";'],
    ["re-export", 'export { value } from "@/fixtures/excluded";'],
    ["literal dynamic import", 'void import /* example */ ( /* example */ "@/fixtures/excluded");'],
    ["require", 'const value = require /* example */ ( /* example */ "@/fixtures/excluded");'],
    // Erased at runtime, but tsc in the image still resolves this dependency.
    ["type-only", 'import type { Value } from "@/fixtures/excluded";'],
  ])("rejects an excluded module referenced by %s", (_name, source) => {
    expect(releaseBuildInputProblems(fixture(source), ["src/entry.ts"])).toEqual([
      "src/entry.ts -> src/fixtures/excluded.ts (excluded build input)",
    ]);
  });

  it.each([
    '// import { value } from "@/fixtures/excluded";',
    '/* import "@/fixtures/excluded"; */',
    `const example = 'import { value } from "@/fixtures/excluded";';`,
    'const example = `import "@/fixtures/excluded";`;',
    'const example = `prefix ${1} import "@/fixtures/excluded";`;',
  ])("ignores import examples in comments and strings: %s", source => {
    expect(releaseBuildInputProblems(fixture(source), ["src/entry.ts"])).toEqual([]);
  });

  it("accepts dependencies included in the selection", () => {
    const root = fixture('import { value } from "./fixtures/excluded.js";');
    expect(releaseBuildInputProblems(root, ["src/entry.ts", "src/fixtures/excluded.ts"])).toEqual([]);
  });

  it("ignores external packages and Node builtins", () => {
    const root = fixture('import "external-package"; import "node:fs";');
    expect(releaseBuildInputProblems(root, ["src/entry.ts"])).toEqual([]);
  });

  it("ignores an installed package that TypeScript resolves as an external library", () => {
    const root = fixture('import "installed-package";', {
      "node_modules/installed-package/package.json": JSON.stringify({ name: "installed-package", types: "index.d.ts" }),
      "node_modules/installed-package/index.d.ts": "export {};",
    });
    expect(releaseBuildInputProblems(root, ["src/entry.ts"])).toEqual([]);
  });

  it("rejects an explicit relative import into node_modules", () => {
    const root = fixture('import "../node_modules/local/file";', { "node_modules/local/file.ts": "export {};" });
    expect(releaseBuildInputProblems(root, ["src/entry.ts"])).toEqual([
      "src/entry.ts -> node_modules/local/file.ts (excluded build input)",
    ]);
  });

  it("rejects a local import that resolves outside the repository", () => {
    const root = fixture("");
    const outside = `${root}-outside.ts`;
    fixtures.push(outside);
    writeFileSync(outside, "export {};");
    const specifier = `../../${outside.split("/").pop()!.replace(/\.ts$/, "")}`;
    writeFileSync(join(root, "src/entry.ts"), `import "${specifier}";`);
    expect(releaseBuildInputProblems(root, ["src/entry.ts"])).toEqual([
      `src/entry.ts -> ${specifier} (resolves outside the repository)`,
    ]);
  });

  it.each(["./missing", "@/missing"])("rejects an unresolved repository import: %s", specifier => {
    const root = fixture(`import "${specifier}";`);
    expect(releaseBuildInputProblems(root, ["src/entry.ts"])).toEqual([
      `src/entry.ts -> ${specifier} (unresolved repository import)`,
    ]);
  });

  it("checks imports in every supported source extension", () => {
    const entry = "src/entry.ts";
    const otherEntries = ["tsx", "mts", "cts", "js", "mjs", "cjs"].map(extension => `src/entry.${extension}`);
    const source = 'import "./fixtures/excluded";';
    const root = fixture(source, Object.fromEntries(otherEntries.map(file => [file, source])), entry);
    const selected = [entry, ...otherEntries];
    expect(releaseBuildInputProblems(root, selected)).toEqual(
      selected.map(file => `${file} -> src/fixtures/excluded.ts (excluded build input)`),
    );
  });

  it.each([["mjs", "mts"], ["cjs", "cts"]])("uses .%s to .%s extension substitution", (specifier, target) => {
    const root = fixture(`import "./fixtures/module.${specifier}";`, { [`src/fixtures/module.${target}`]: "export {};" });
    expect(releaseBuildInputProblems(root, ["src/entry.ts"])).toEqual([
      `src/entry.ts -> src/fixtures/module.${target} (excluded build input)`,
    ]);
  });

  it("uses aliases from the supplied tsconfig instead of assuming @/", () => {
    const root = fixture('import "#local/excluded";', {
      "tsconfig.json": JSON.stringify({ compilerOptions: {
        module: "esnext", moduleResolution: "bundler", paths: { "#local/*": ["./src/fixtures/*"] },
      } }),
    });
    expect(releaseBuildInputProblems(root, ["src/entry.ts"])).toEqual([
      "src/entry.ts -> src/fixtures/excluded.ts (excluded build input)",
    ]);
  });

  it("checks CSS assets that Next bundles outside TypeScript module resolution", () => {
    const root = fixture('import "./styles.css";', { "src/styles.css": "body {}" });
    expect(releaseBuildInputProblems(root, ["src/entry.ts", "src/styles.css"])).toEqual([]);
    expect(releaseBuildInputProblems(root, ["src/entry.ts"])).toEqual([
      "src/entry.ts -> src/styles.css (excluded build input)",
    ]);
  });

  it("allows the generated Next declarations from next-env.d.ts", () => {
    const names = ["dev/types/routes.d.ts", "dev/types/root-params.d.ts", "types/routes.d.ts", "types/root-params.d.ts"];
    const imports = names.map(name => `import "./.next/${name}";`).join("\n");
    const root = fixture("", { "next-env.d.ts": imports });
    expect(releaseBuildInputProblems(root, ["next-env.d.ts"])).toEqual([]);
  });

  it("rejects the same Next-generated import from any other source", () => {
    const root = fixture('import "../.next/dev/types/routes.d.ts";');
    expect(releaseBuildInputProblems(root, ["src/entry.ts"])).toEqual([
      "src/entry.ts -> ../.next/dev/types/routes.d.ts (unresolved repository import)",
    ]);
  });

  it("still checks non-.next imports from next-env.d.ts", () => {
    const root = fixture("", { "next-env.d.ts": 'import "./src/fixtures/excluded";' });
    expect(releaseBuildInputProblems(root, ["next-env.d.ts"])).toEqual([
      "next-env.d.ts -> src/fixtures/excluded.ts (excluded build input)",
    ]);
  });

  it("does not exempt arbitrary .next imports from next-env.d.ts", () => {
    const root = fixture("", { "next-env.d.ts": 'import "./.next/dev/types/unexpected.d.ts";' });
    expect(releaseBuildInputProblems(root, ["next-env.d.ts"])).toEqual([
      "next-env.d.ts -> ./.next/dev/types/unexpected.d.ts (unresolved repository import)",
    ]);
  });

  it("uses the same selection in a source snapshot without Git metadata (quality image)", () => {
    expect(contextFiles(process.cwd(), true)).toEqual(contextFiles(process.cwd()));
  });

  it("keeps every repository module imported by the actual release build inputs", () => {
    const root = process.cwd();
    const files = contextFiles(root);
    expect(files.length).toBeGreaterThan(0);
    expect(releaseBuildInputProblems(root, files)).toEqual([]);
  });

  // #197: snapshot-builder inputs never reach a release bundle image; quality keeps them.
  it("keeps config/public-snapshot/ out of the release build context", () => {
    expect(existsSync("config/public-snapshot/source-values.json")).toBe(true);
    expect(contextFiles(process.cwd()).filter(name => name.startsWith("config/public-snapshot/"))).toEqual([]);
  });
});
