import { createHash, createHmac } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
// @ts-expect-error JavaScript build tooling has no declaration file.
import { scanSnapshotTree } from "../../scripts/release/build-public-snapshot.mjs";

const builder = path.resolve("scripts/release/build-public-snapshot.mjs");
const roots: string[] = [];
const privateValues = { "host-prefix": "example-host-prefix", "device-label": "example-device", "old-repository": "example-owner/example-repo", "former-handle": "example-former-handle" };
// The salt is private like the values: a keyed hash of a guessable value reveals nothing without it.
const privateSalt = "example-salt-0123456789abcdef";
const privateInput = { salt: privateSalt, ...privateValues };
const actions: Record<string, string> = { "host-prefix": "substitute", "device-label": "refuse-device", "old-repository": "private-repository", "former-handle": "refuse" };
const policyFor = (values: Record<string, string>) => Object.entries(values).map(([id, value]) => ({
  id, category: id, hmacSha256: createHmac("sha256", privateSalt).update(value.toLowerCase()).digest("hex"), action: actions[id],
}));
const privatePolicy = policyFor(privateValues);
const fixtureEnv = (source: string) => ({ ...process.env, SCOPESIGMA_SNAPSHOT_PRIVATE: path.join(source, "..", "private.json") });
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function snapshotTree() {
  const root = mkdtempSync(path.join(os.tmpdir(), "public-snapshot-")); roots.push(root);
  const source = path.join(root, "source"); mkdirSync(source);
  const files = {
    "CHANGELOG.md": "# Change log\n[v0.3.0](docs/releases/v0.3.0.md)\n",
    "docs/releases/v0.3.0.md": "# ScopeΣ v0.3.0\nRelease status: NOT A RELEASE\n",
    "logs/private.md": "Private synthetic evidence",
    "docs/DEVELOPMENT_HANDOFF.md": "Private handoff",
    "README.md": "[record](logs/private.md#entry)\n[handoff](docs/DEVELOPMENT_HANDOFF.md)\nhttps://github.com/rene-ullrich/ScopeDelta/issues/75\n",
    "config/public-snapshot/exclude.txt": "# Private evidence\nlogs/**\ndocs/operations/SITE_PRIVATE.md\nconfig/gate/former-names.json\n",
    "config/public-snapshot/replace/docs/DEVELOPMENT_HANDOFF.md": "# Public handoff\n",
  };
  for (const [file, value] of Object.entries(files)) { mkdirSync(path.dirname(path.join(source, file)), { recursive: true }); writeFileSync(path.join(source, file), value); }
  writeFileSync(path.join(root, "private.json"), JSON.stringify(privateInput), { mode: 0o600 });
  writeFileSync(path.join(source, "config/public-snapshot/private-identifiers.json"), JSON.stringify(privatePolicy));
  return { root, source };
}
function fixture() {
  const { root, source } = snapshotTree();
  git(source, "init", "-q", "--initial-branch=main");
  git(source, "config", "user.name", "Synthetic author"); git(source, "config", "user.email", "author@example.test");
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic input");
  return { root, source, rev: git(source, "rev-parse", "HEAD") };
}
function scan({ root, source }: ReturnType<typeof snapshotTree>) {
  const out = path.join(root, "public");
  mkdirSync(out, { recursive: true });
  scanSnapshotTree(source, { source, out, publicRepo: "example/public", privateInput: fixtureEnv(source).SCOPESIGMA_SNAPSHOT_PRIVATE });
}
function scanFailure(tree: ReturnType<typeof snapshotTree>) {
  try {
    scan(tree);
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
  throw new Error("Snapshot scan unexpectedly passed.");
}
function build(source: string, rev: string, out: string, extra: string[] = []) {
  mkdirSync(out);
  return spawnSync(process.execPath, [builder, "--rev", rev, "--out", out, "--public-repo", "example/public", ...extra], { cwd: source, encoding: "utf8", env: fixtureEnv(source) });
}
// Source-value redactions are keyed with the real private salt and target real records; they are covered separately.
function copyRealPolicy(source: string) {
  cpSync("config/public-snapshot", path.join(source, "config/public-snapshot"), { recursive: true });
  rmSync(path.join(source, "config/public-snapshot/source-values.json"), { force: true });
  writeFileSync(path.join(source, "config/public-snapshot/private-identifiers.json"), JSON.stringify(privatePolicy));
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
it("exports a reproducible one-commit repository with omissions, replacement and public links", () => {
  const { source, rev, root } = fixture();
  const out = path.join(root, "public"); const run = build(source, rev, out);
  expect(run.status, run.stderr).toBe(0);
  expect(readFileSync(path.join(out, "README.md"), "utf8")).toBe("record\n[handoff](docs/DEVELOPMENT_HANDOFF.md)\n#75 (private development tracker)\n");
  expect(readFileSync(path.join(out, "docs/DEVELOPMENT_HANDOFF.md"), "utf8")).toBe("# Public handoff\n");
  expect(readFileSync(path.join(out, "CHANGELOG.md"), "utf8")).toContain("docs/releases/v0.3.0.md");
  expect(readFileSync(path.join(out, "docs/releases/v0.3.0.md"), "utf8")).toContain("ScopeΣ v0.3.0");
  expect(git(out, "rev-list", "--all", "--count")).toBe("1");
  expect(git(out, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
  expect(git(out, "remote")).toBe(""); expect(git(out, "status", "--porcelain")).toBe("");
  expect(existsSync(path.join(out, ".git/hooks"))).toBe(false);
  // Git renders a UTC offset as "+00:00" or "Z" depending on its version; compare instants.
  expect(git(out, "show", "-s", "--format=%at|%ct")).toBe(`${Date.parse("2000-01-01T00:00:00Z") / 1000}|${Date.parse("2000-01-01T00:00:00Z") / 1000}`);
  expect(git(out, "show", "-s", "--format=%an <%ae>|%cn <%ce>")).toBe("René Ullrich <15967866+rene-ullrich@users.noreply.github.com>|René Ullrich <15967866+rene-ullrich@users.noreply.github.com>");
  const manifest = JSON.parse(readFileSync(path.join(out, ".git/public-snapshot-manifest.json"), "utf8"));
  expect(manifest.fileCount).toBe(7);
  expect(manifest.sourceRevision).toBe(rev); expect(manifest.commitHash).toBe(git(out, "rev-parse", "HEAD"));
  expect(manifest.treeHash).toBe(git(out, "rev-parse", "HEAD^{tree}")); expect(manifest.fileListSha256).toMatch(/^[a-f0-9]{64}$/);
  const again = path.join(root, "again"); expect(build(source, rev, again).status).toBe(0);
  expect(git(again, "rev-parse", "HEAD")).toBe(manifest.commitHash);
  expect(spawnSync("git", ["cat-file", "-e", rev], { cwd: out }).status).not.toBe(0);
});
it("omits the former-names policy from the public snapshot while allowing retained policy references", () => {
  const { source, root } = fixture();
  const policy = "config/gate/former-names.json";
  const excludedPaths = readFileSync("config/public-snapshot/exclude.txt", "utf8").split("\n")
    .map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  expect(excludedPaths).toContain(policy);
  copyRealPolicy(source);
  // Populate omitted targets so the builder applies its actual omitted-reference check.
  for (const excluded of excludedPaths) {
    const file = excluded.replaceAll("**", "fixture.txt").replaceAll("*", "fixture");
    const target = path.join(source, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "Private fixture\n");
  }
  mkdirSync(path.dirname(path.join(source, policy)), { recursive: true });
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  writeFileSync(path.join(source, policy), JSON.stringify({
    denied: [{ category: "former product name", prefix: "re", length: 15, sha256: digest("retired-fixture") }],
    allowedRecords: [],
    existingLines: {},
  }, null, 2) + "\n");
  // Copy every retained file the real allowlist lets name the policy. Deriving the list keeps this
  // test's import closure free of the (database-backed) test files it copies as plain text.
  const allowlist = JSON.parse(readFileSync("config/public-snapshot/allowlist.json", "utf8")) as { omittedPaths: { file: string; literal: string }[] };
  const retainedReferences = allowlist.omittedPaths.filter(entry => entry.literal === policy).map(entry => entry.file)
    .filter(file => !file.startsWith("config/public-snapshot/") && file !== "src/verification/public-snapshot.test.ts");
  expect(retainedReferences).toContain("scripts/dev/check-former-names.mjs");
  for (const retained of retainedReferences) {
    const target = path.join(source, retained);
    mkdirSync(path.dirname(target), { recursive: true });
    cpSync(retained, target);
  }
  mkdirSync(path.join(source, "src/verification"), { recursive: true });
  writeFileSync(path.join(source, "src/verification/public-snapshot.test.ts"), 'const policy = "config/gate/former-names.json";\n');
  git(source, "add", ".");
  git(source, "commit", "-qm", "Former name policy fixture");
  const out = path.join(root, "public");
  const run = build(source, "HEAD", out);
  expect(run.status, run.stderr).toBe(0);
  expect(existsSync(path.join(out, policy))).toBe(false);
});

it("skips the former-names check in the public snapshot while keeping the private guard strict", () => {
  const { source, root } = fixture();
  const guard = "scripts/dev/check-former-names.mjs";
  const policy = "config/gate/former-names.json";
  const retained = "fixture.txt";
  const retired = "retired-fixture";
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const policyText = JSON.stringify({
    denied: [{
      category: "former product name", prefix: retired.slice(0, 2), length: retired.length, sha256: digest(retired),
    }],
    allowedRecords: [digest("docs/archive/")],
    existingLines: {},
  });
  const files = {
    [guard]: readFileSync(guard, "utf8"),
    [policy]: policyText,
    [retained]: "neutral\n",
    "config/public-snapshot/allowlist.json": JSON.stringify({
      omittedPaths: [
        { file: "config/public-snapshot/exclude.txt", literal: policy, reason: "Exclusion declaration." },
        { file: "config/public-snapshot/allowlist.json", literal: policy, reason: "Allowlist inventory." },
        { file: guard, literal: policy, reason: "Optional policy path guarded by hasFormerNamePolicy." },
      ],
    }),
  };
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(source, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  git(source, "add", ".");
  git(source, "commit", "-qm", "Guard fixture");
  const probe = (checkout: string) => {
    const paths = git(checkout, "ls-files", "-z").split("\0").filter(Boolean);
    const script = `
      import { formerNameFindings, hasFormerNamePolicy } from "./${guard}";
      const present = hasFormerNamePolicy(process.cwd());
      console.log(JSON.stringify({ present, findings: present ? formerNameFindings(process.cwd(), ${JSON.stringify(paths)}) : null }));
    `;
    return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: checkout, encoding: "utf8" })) as { present: boolean; findings: string[] | null };
  };
  expect(probe(source)).toEqual({ present: true, findings: [] });
  const out = path.join(root, "public");
  const built = build(source, "HEAD", out);
  expect(built.status, built.stderr).toBe(0);
  expect(existsSync(path.join(out, policy))).toBe(false);
  expect(probe(out)).toEqual({ present: false, findings: null });
  expect(readFileSync(path.join(source, policy), "utf8")).toBe(policyText);
  writeFileSync(path.join(source, retained), `legacy = ${retired}\n`);
  expect(probe(source)).toEqual({ present: true, findings: [`${retained}:1: former product name`] });
});

function pinnedFixtureBuild(stale: boolean) {
  const { source, root } = fixture();
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const rewritten = "scripts/fixture.sh", kept = "scripts/kept.sh";
  const contents = { [rewritten]: `project=${privateValues["host-prefix"]}\n`, [kept]: "echo kept\n" };
  const pins = Object.fromEntries(Object.entries(contents).map(([file, text]) => [file, digest(text)]));
  if (stale) pins[rewritten] = digest("reviewed earlier\n");
  const groups = { parallel: [], dbIsolated: [], serialGroups: { sample: { resource: "process", files: ["src/sample.test.ts"], fixtureRoots: pins } } };
  for (const [file, text] of Object.entries({ ...contents, "config/unit-test-groups.json": JSON.stringify(groups, null, 2) + "\n" })) {
    mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    writeFileSync(path.join(source, file), text);
  }
  git(source, "add", ".");
  git(source, "commit", "-qm", "Fixture pins");
  const out = path.join(root, "public");
  return { source, out, rewritten, pins, digest, run: build(source, "HEAD", out) };
}
it("re-pins process fixtures the export rewrites, leaving the source untouched", () => {
  const { source, out, rewritten, pins, digest, run } = pinnedFixtureBuild(false);
  expect(run.status, run.stderr).toBe(0);
  const exportedText = readFileSync(path.join(out, rewritten), "utf8");
  expect(exportedText).toBe("project=scopesigma-site\n");
  const exported = JSON.parse(readFileSync(path.join(out, "config/unit-test-groups.json"), "utf8")).serialGroups.sample.fixtureRoots;
  expect(exported).toEqual({ ...pins, [rewritten]: digest(exportedText) });
  expect(JSON.parse(readFileSync(path.join(source, "config/unit-test-groups.json"), "utf8")).serialGroups.sample.fixtureRoots).toEqual(pins);
});
it("refuses to re-pin a rewritten fixture whose source pin is already stale", () => {
  const { rewritten, run } = pinnedFixtureBuild(true);
  expect(run.status).not.toBe(0);
  expect(run.stderr).toContain(`Fixture binding ${rewritten} in sample is stale in the source`);
});

it.each(["dirty", "unknown", "nonempty", "symlink"])("refuses unsafe input: %s", kind => {
  const { source, rev, root } = fixture();
  const out = path.join(root, "public");
  if (kind === "dirty") writeFileSync(path.join(source, "uncommitted.txt"), "never publish");
  if (kind === "symlink") {
    execFileSync("ln", ["-s", "/etc/passwd", path.join(source, "outside")]);
    git(source, "add", "."); git(source, "commit", "-qm", "Synthetic symlink");
  }
  const run = kind === "nonempty" ? (() => {
    mkdirSync(out); writeFileSync(path.join(out, "keep"), "keep");
    return spawnSync(process.execPath, [builder, "--rev", rev, "--out", out], { cwd: source, encoding: "utf8", env: fixtureEnv(source) });
  })() : build(source, kind === "unknown" ? "missing-revision" : kind === "symlink" ? "HEAD" : rev, out);
  expect(run.status).not.toBe(0);
  if (kind === "nonempty") expect(readFileSync(path.join(out, "keep"), "utf8")).toBe("keep");
});
it("unwraps encoded, reference, image and HTML links while preserving retained anchors", () => {
  const { source, root } = fixture();
  writeFileSync(path.join(source, "README.md"), '[encoded](logs%2Fprivate.md?q=1#anchor)\n[ref][private]\n[private]: logs/private.md\n![caption](logs/private.md)\n<a href="logs/private.md">label</a>\n[public](docs/DEVELOPMENT_HANDOFF.md#public-handoff)\n');
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic links");
  const out = path.join(root, "public"); const run = build(source, "HEAD", out);
  expect(run.status, run.stderr).toBe(0);
  const text = readFileSync(path.join(out, "README.md"), "utf8");
  expect(text).toBe('encoded\nref\n\ncaption\nlabel\n[public](docs/DEVELOPMENT_HANDOFF.md#public-handoff)\n');
});
it.each(["*.ps1 text eol=crlf\n", "*.ps1 text eol=crlf\n*.txt export-subst ident filter=synthetic\nkept.txt export-ignore\n"])("exports committed bytes and executable mode without applying attributes: %s", attributes => {
  const { source, root } = fixture();
  const files = {
    ".gitattributes": attributes,
    "deploy.ps1": "Write-Output 'Synthetic LF script'\n",
    "kept.txt": "$Format:%H$ $Id$\n",
    "binary.bin": Buffer.from([0, 0xff, 0x0a, 0x0d, 0]),
    "run.sh": "#!/bin/sh\nexit 0\n",
  };
  for (const [file, bytes] of Object.entries(files)) writeFileSync(path.join(source, file), bytes);
  chmodSync(path.join(source, "run.sh"), 0o755);
  git(source, "add", ".");
  git(source, "commit", "-qm", "Synthetic export attributes");
  git(source, "config", "filter.synthetic.smudge", "sed s/Synthetic/Changed/g");
  const out = path.join(root, "public");
  const result = build(source, "HEAD", out);
  expect(result.status, result.stderr).toBe(0);
  for (const file of Object.keys(files)) {
    const blob = execFileSync("git", ["show", `HEAD:${file}`], { cwd: source });
    expect(readFileSync(path.join(out, file)), file).toEqual(blob);
    expect(execFileSync("git", ["show", `HEAD:${file}`], { cwd: out }), file).toEqual(blob);
  }
  expect(readFileSync(path.join(out, "deploy.ps1"), "utf8")).not.toContain("\r");
  expect(statSync(path.join(out, "run.sh")).mode & 0o111).toBe(0o111);
});

it.each(["content", "missing", "extra"])("keeps the committed-tree guard fail-closed after export: %s", alteration => {
  const { source, root } = fixture();
  const tree = path.join(root, "export"); mkdirSync(tree);
  // Import the same export/verify boundaries used by main, without bypassing either guard.
  const script = `
    import { exportCommittedTree, verifyCommittedTree } from ${JSON.stringify(pathToFileURL(builder).href)};
    import { writeFileSync, unlinkSync } from 'node:fs';
    const [source, tree, alteration] = process.argv.slice(1);
    exportCommittedTree(source, 'HEAD', tree);
    verifyCommittedTree(source, 'HEAD', tree);
    if (alteration === 'content') writeFileSync(tree + '/README.md', 'Genuinely altered bytes');
    else if (alteration === 'missing') unlinkSync(tree + '/README.md');
    else writeFileSync(tree + '/extra.txt', 'Unexpected file');
    try { verifyCommittedTree(source, 'HEAD', tree); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, source, tree, alteration], { encoding: "utf8" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(alteration === "content"
    ? "archive differs from the committed tree (content): README.md"
    : "archive differs from the committed tree (file list");
});

it("uses the public target and rewrites the explicit URL/slug table while preserving profiles and source fixtures", () => {
  const { source, root } = fixture();
  const examples = [
    ["https://github.com/rene-ullrich/ScopeDelta/issues/new", "https://github.com/Ullrich-Labs/ScopeSigma/issues/new"],
    ["https://github.com/example-owner/example-repo/releases/latest", "https://github.com/Ullrich-Labs/ScopeSigma/releases/latest"],
    ["https://github.com/rene-ullrich/ScopeDelta/blob/main/LICENSING.md", "https://github.com/Ullrich-Labs/ScopeSigma/blob/main/LICENSING.md"],
    ["https://github.com/rene-ullrich/ScopeDelta.git", "https://github.com/Ullrich-Labs/ScopeSigma.git"],
    ["SCOPESIGMA_BUG_REPORT_URL=https://github.com/rene-ullrich/ScopeDelta/issues/new", "SCOPESIGMA_BUG_REPORT_URL=https://github.com/Ullrich-Labs/ScopeSigma/issues/new"],
    ["example-owner/example-repo", "Ullrich-Labs/ScopeSigma"],
    ["https://img.shields.io/github/v/release/rene-ullrich/ScopeDelta?label=release", "https://img.shields.io/github/v/release/Ullrich-Labs/ScopeSigma?label=release"],
    ["https://api.github.com/repos/example-owner/example-repo/issues", "https://api.github.com/repos/Ullrich-Labs/ScopeSigma/issues"],
    ["https://raw.githubusercontent.com/rene-ullrich/ScopeDelta/main/README.md", "https://raw.githubusercontent.com/Ullrich-Labs/ScopeSigma/main/README.md"],
    ["git@github.com:example-owner/example-repo.git", "git@github.com:Ullrich-Labs/ScopeSigma.git"],
    ["https://GITHUB.COM/RENE-ULLRICH/SCOpEDELTA/releases", "https://GITHUB.COM/Ullrich-Labs/ScopeSigma/releases"],
    ["RENE-ULLRICH/SCOpEDELTA", "Ullrich-Labs/ScopeSigma"],
    ["https://github.com/rene-ullrich", "https://github.com/rene-ullrich"],
    ["https://github.com/rene-ullrich/ScopeDelta-tools", "https://github.com/rene-ullrich/ScopeDelta-tools"],
  ];
  writeFileSync(path.join(source, "links.txt"), examples.map(row => row[0]).join("\n"));
  writeFileSync(path.join(source, "LICENSING.md"), "# Synthetic licence route\n");
  const privateRepositories = ["links.txt", "config/public-snapshot/allowlist.json"].flatMap(file => [
    { file, literal: "https://github.com/rene-ullrich/ScopeDelta-tools", reason: "Distinct neighbouring repository; synthetic boundary case." },
  ]);
  writeFileSync(path.join(source, "config/public-snapshot/allowlist.json"), JSON.stringify({ privateRepositories }));
  for (const file of ["src/tracker.ts", "tests/tracker.ts", "scripts/tracker.test.mjs", "scripts/tracker.spec.ts"]) {
    mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    writeFileSync(path.join(source, file), 'const repository = "rene-ullrich/ScopeDelta";\n');
  }
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic rewrite table");
  const out = path.join(root, "public"); mkdirSync(out);
  const result = spawnSync(process.execPath, [builder, "--rev", "HEAD", "--out", out], { cwd: source, encoding: "utf8", env: fixtureEnv(source) });
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(path.join(out, "links.txt"), "utf8")).toBe(examples.map(row => row[1]).join("\n"));
  for (const file of ["src/tracker.ts", "tests/tracker.ts", "scripts/tracker.test.mjs", "scripts/tracker.spec.ts"]) expect(readFileSync(path.join(out, file), "utf8")).toBe('const repository = "rene-ullrich/ScopeDelta";\n');
  expect(JSON.parse(result.stdout).publicRepository).toBe("Ullrich-Labs/ScopeSigma");
});
it("refuses private repository routes embedded in a binary asset rather than publishing them", () => {
  const { source, root } = fixture();
  writeFileSync(path.join(source, "asset.bin"), Buffer.from("synthetic\0https://github.com/rene-ullrich/ScopeDelta/issues/new"));
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic binary route");
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Private repository reference in binary asset");
});

it.each(["logs", "site", "handoff", "former-names"])("refuses a policy that leaves required private records unprotected: %s", kind => {
  const { source, root } = fixture();
  const policy = path.join(source, "config/public-snapshot/exclude.txt");
  if (kind === "logs") writeFileSync(policy, "docs/operations/SITE_PRIVATE.md\nconfig/gate/former-names.json\n");
  else if (kind === "site") writeFileSync(policy, "logs/**\nconfig/gate/former-names.json\n");
  else if (kind === "former-names") writeFileSync(policy, "logs/**\ndocs/operations/SITE_PRIVATE.md\n");
  else rmSync(path.join(source, "config/public-snapshot/replace/docs/DEVELOPMENT_HANDOFF.md"));
  git(source, "add", "-A"); git(source, "commit", "-qm", "Synthetic unsafe policy");
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Required private policy");
});

it("keeps operator test dependencies with the real committed publication policy", () => {
  const exclusions = readFileSync("config/public-snapshot/exclude.txt", "utf8").split(/\r?\n/).filter(line => line && !line.startsWith("#"));
  expect(exclusions).toContain("logs/**");
  expect(exclusions).toContain("docs/operations/SITE_PRIVATE.md");
  expect(exclusions.includes("docs/DEVELOPMENT_HANDOFF.md") || existsSync("config/public-snapshot/replace/docs/DEVELOPMENT_HANDOFF.md")).toBe(true);
  expect(exclusions).not.toContain("docs/operations/pilot/launch-checklist.md");
  const { source, root } = fixture();
  copyRealPolicy(source);
  mkdirSync(path.join(source, "docs/operations/pilot"), { recursive: true });
  writeFileSync(path.join(source, "docs/operations/pilot/launch-checklist.md"), "# Reusable operator procedure\n");
  mkdirSync(path.join(source, "src"));
  writeFileSync(path.join(source, "src/operator-check.ts"), 'readFileSync("docs/operations/pilot/launch-checklist.md", "utf8");\n');
  git(source, "add", "."); git(source, "commit", "-qm", "Real publication policy");
  const out = path.join(root, "public"), result = build(source, "HEAD", out);
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(path.join(out, "docs/operations/pilot/launch-checklist.md"), "utf8")).toBe("# Reusable operator procedure\n");
  expect(existsSync(path.join(out, "config/public-snapshot/replace/docs/DEVELOPMENT_HANDOFF.md"))).toBe(true);
});

it("omits the private front page and workflow skills with the real publication policy", () => {
  const { source, root } = fixture();
  copyRealPolicy(source);
  const names = ["workflow", "evaluate", "benchmark", "digest"].map(kind => `scope-${kind}`);
  const github = ".github";
  const frontPage = path.posix.join(github, "README.md");
  const skillFiles = names.map(name => path.posix.join(github, "workflow-skills", name, "SKILL.md"));
  const neighboringFile = path.posix.join(github, "PULL_REQUEST_TEMPLATE.md");
  const productReadme = "# Public product README\n";
  const files = {
    "README.md": productReadme,
    [frontPage]: names.join("\n"),
    [neighboringFile]: "# Pull request\n",
    ...Object.fromEntries(skillFiles.map((file, index) => [file, `---\nname: ${names[index]}\n---\n`])),
  };
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(source, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
  git(source, "add", ".");
  git(source, "commit", "-qm", "Synthetic private front page and skill sources");
  const out = path.join(root, "public");
  const result = build(source, "HEAD", out);
  expect(result.status, result.stderr).toBe(0);
  const publishedFiles = git(out, "ls-files").split("\n");
  for (const file of [frontPage, ...skillFiles]) expect(publishedFiles).not.toContain(file);
  expect(readFileSync(path.join(out, "README.md"), "utf8")).toBe(productReadme);
  expect(publishedFiles).toContain(neighboringFile);
  expect(publishedFiles.filter(file => names.some(name => file.includes(name)))).toEqual([]);
  const matches = spawnSync("git", ["grep", "-aFi", ...names.flatMap(name => ["-e", name]), "HEAD"], { cwd: out, encoding: "utf8" });
  expect(matches.status, matches.stderr || matches.stdout).toBe(1);
});

it.each(["src/reader.ts", "tests/reader.ts", "scripts/reader.mjs", "config/reader.json"])("refuses a retained executable/configuration dependency on an omitted file: %s", file => {
  const tree = snapshotTree();
  const { source } = tree;
  mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
  writeFileSync(path.join(source, file), 'readFileSync("logs/private.md", "utf8");\n');
  const message = scanFailure(tree);
  expect(message).toContain(`Omitted file reference in ${file}: logs/private.md`);
});

it("allows only explicitly reasoned file/literal exceptions for historical omitted-path labels", () => {
  const { source, root } = fixture();
  const label = 'Historical label: logs/private.md\n';
  writeFileSync(path.join(source, "config/archive-label.txt"), label);
  const entries = ["config/archive-label.txt", "config/public-snapshot/allowlist.json"].map(file => ({ file, literal: "logs/private.md", reason: "Inventory label, not a file dependency." }));
  const policy = path.join(source, "config/public-snapshot/allowlist.json");
  writeFileSync(policy, JSON.stringify({ omittedPaths: entries }));
  git(source, "add", "."); git(source, "commit", "-qm", "Reasoned historical label");
  const out = path.join(root, "public"), result = build(source, "HEAD", out);
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(path.join(out, "config/archive-label.txt"), "utf8")).toBe(label);
  writeFileSync(policy, JSON.stringify({ omittedPaths: [{ file: "config/archive-label.txt", literal: "logs/private.md" }] }));
  git(source, "add", "."); git(source, "commit", "-qm", "Invalid exception without reason");
  const invalid = build(source, "HEAD", path.join(root, "invalid"));
  expect(invalid.status).not.toBe(0);
  expect(invalid.stderr).toContain("Allowlist entries require an exact file, literal and one-line reason");
});

it.each(["https://unknown.example/prefix/RENE-ULLRICH/SCOpEDELTA", "https://mirror.github.com/rene-ullrich/ScopeDelta/issues"])("detects private slugs case-insensitively even outside recognized URL hosts: %s", reference => {
  const tree = snapshotTree();
  const { source } = tree;
  writeFileSync(path.join(source, "unknown.txt"), reference + "\n");
  const message = scanFailure(tree);
  expect(message).toContain("Private repository reference remains: unknown.txt");
});

it("removes historical tracker and revision routes while retaining real public counterparts", () => {
  const { source, root } = fixture();
  const historical = [
    ["issues/75", "#75 (private development tracker)"],
    ["issues/75#issuecomment-123", "#75 (private development tracker)"],
    ["#issuecomment-123", "private development tracker comment"],
    ["pull/14", "private pull request #14"],
    ["commit/abcdef1234567890", "private commit abcdef1"],
    ["compare/main...feature", "private development comparison"],
    ["releases/tag/v1.2.3", "private development release"],
    ["tree/v1.2.3/docs", "private development file reference"],
    ["blob/feature/README.md", "private development file reference"],
    ["actions/runs/321", "private development workflow run"],
    ["blob/main/logs/private.md", "private development file reference"],
    ["blob/main/missing.md", "private development file reference"],
    ["settings", "private development repository reference"],
  ];
  const rows = ["rene-ullrich/ScopeDelta", "example-owner/example-repo"].flatMap(repository => historical.map(([route, neutral]) => [
    `https://github.com/${repository}${route!.startsWith("#") ? "" : "/"}${route}`, neutral,
  ]));
  rows.push(
    ["https://api.github.com/repos/rene-ullrich/ScopeDelta/issues/75", "#75 (private development tracker)"],
    ["https://raw.githubusercontent.com/example-owner/example-repo/v1.2.3/README.md", "private development file reference"],
  );
  writeFileSync(path.join(source, "history.md"), rows.map(([url], index) => `[decision-${index}](${url})`).join("\n")
    + `\n[reference][old]\n[old]: ${rows[0]![0]}\n`);
  writeFileSync(path.join(source, "history.html"), rows.map(([url], index) => `<a href="${url}">decision-${index}</a>`).join("\n"));
  writeFileSync(path.join(source, "history.txt"), rows.map(([url]) => url).join("\n"));
  const safe = ["", "/issues", "/issues/new?template=bug.md", "/releases", "/releases/latest", "/blob/main/README.md", "/tree/main/docs", ".git"];
  writeFileSync(path.join(source, "safe.txt"), safe.map(route => `https://github.com/rene-ullrich/ScopeDelta${route}`).join("\n"));
  mkdirSync(path.join(source, "src"));
  const sourceFixture = '// https://github.com/rene-ullrich/ScopeDelta/issues/75#issuecomment-123\n';
  writeFileSync(path.join(source, "src/history.ts"), sourceFixture);
  const markdownFixture = "[private fixture](https://github.com/example-owner/example-repo/commit/abcdef1234567890)\n";
  writeFileSync(path.join(source, "src/history.md"), markdownFixture);
  git(source, "add", "."); git(source, "commit", "-qm", "Historical versus portable routes");
  const out = path.join(root, "public"), result = build(source, "HEAD", out);
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(path.join(out, "history.md"), "utf8")).toBe(rows.map((_, index) => `decision-${index}`).join("\n") + "\nreference\n\n");
  expect(readFileSync(path.join(out, "history.html"), "utf8")).toBe(rows.map((_, index) => `decision-${index}`).join("\n"));
  expect(readFileSync(path.join(out, "history.txt"), "utf8")).toBe(rows.map(([, neutral]) => neutral).join("\n"));
  expect(readFileSync(path.join(out, "safe.txt"), "utf8")).toBe(safe.map(route => `https://github.com/example/public${route}`).join("\n"));
  expect(readFileSync(path.join(out, "src/history.ts"), "utf8")).toBe(sourceFixture);
  expect(readFileSync(path.join(out, "src/history.md"), "utf8")).toBe(markdownFixture);
});

const liveProject = privateValues["host-prefix"], deviceLabel = `device="${privateValues["device-label"]}"`;
it("substitutes host-specific Compose names in every text file, sources and tests included", () => {
  const { source, root } = fixture();
  const files = ["docs/operations/runbook.md", "scripts/guard.sh", "src/guard.test.ts", "tests/guard.ts", "config/compose.yaml"];
  for (const file of files) {
    mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    writeFileSync(path.join(source, file), `docker inspect ${liveProject}-main-postgres-1\n[[ "$p" != ${liveProject.toUpperCase()}* ]]\n`);
  }
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic host names");
  const out = path.join(root, "public"), result = build(source, "HEAD", out);
  expect(result.status, result.stderr).toBe(0);
  for (const file of files) expect(readFileSync(path.join(out, file), "utf8")).toBe('docker inspect scopesigma-site-main-postgres-1\n[[ "$p" != scopesigma-site* ]]\n');
});
it.each(["text", "binary"])("refuses a host-specific identifier the policy does not remove: %s", kind => {
  const tree = snapshotTree();
  const { source } = tree;
  if (kind === "text") writeFileSync(path.join(source, "alert.yml"), `expr: up{${deviceLabel}}\n`);
  else writeFileSync(path.join(source, "asset.bin"), Buffer.from(`synthetic\0${liveProject}-main`));
  const message = scanFailure(tree);
  expect(message).toContain(kind === "text" ? "Host-specific identifier remains in alert.yml" : "Host-specific identifier in binary asset");
});
it("omits the site-specific restart alert with the real committed publication policy", () => {
  const { source, root } = fixture();
  copyRealPolicy(source);
  mkdirSync(path.join(source, "docs/operations/pilot/restart-alert"), { recursive: true });
  writeFileSync(path.join(source, "docs/operations/pilot/restart-alert/rules.yml"), `expr: up{${deviceLabel}}\n`);
  git(source, "add", "."); git(source, "commit", "-qm", "Real policy with restart alert");
  const out = path.join(root, "public"), result = build(source, "HEAD", out);
  expect(result.status, result.stderr).toBe(0);
  // Git never commits the emptied directory; check the committed tree.
  expect(git(out, "ls-files", "docs/operations/pilot")).toBe("");
});

it.each(["device=\"EXAMPLE-DEVICE\"", "device='example-device'", "device=example-device", "device: example-device", "DEVICE = \"EXAMPLE-DEVICE\""])("refuses device label spelling: %s", label => {
  const tree = snapshotTree();
  const { source } = tree;
  writeFileSync(path.join(source, "alert.yml"), label);
  const message = scanFailure(tree);
  expect(message).toContain("Host-specific identifier remains in alert.yml");
});
it("refuses a device label planted in a binary asset", () => {
  const { source, root } = fixture();
  writeFileSync(path.join(source, "asset.bin"), Buffer.from("synthetic\0DEVICE: 'EXAMPLE-DEVICE'"));
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic binary device");
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Host-specific identifier in binary asset");
});
it.each(["missing-env", "missing-file", "missing-id", "wrong-hash", "missing-salt", "wrong-salt"])("refuses invalid private input without exposing values: %s", kind => {
  const { source, root, rev } = fixture();
  const env = fixtureEnv(source);
  if (kind === "missing-env") delete (env as NodeJS.ProcessEnv).SCOPESIGMA_SNAPSHOT_PRIVATE;
  if (kind === "missing-file") rmSync(env.SCOPESIGMA_SNAPSHOT_PRIVATE);
  if (kind === "missing-id") writeFileSync(env.SCOPESIGMA_SNAPSHOT_PRIVATE, JSON.stringify({ ...privateInput, "host-prefix": undefined }));
  if (kind === "wrong-hash") writeFileSync(env.SCOPESIGMA_SNAPSHOT_PRIVATE, JSON.stringify({ ...privateInput, "host-prefix": "other-example-prefix" }));
  if (kind === "missing-salt") writeFileSync(env.SCOPESIGMA_SNAPSHOT_PRIVATE, JSON.stringify(privateValues));
  // A different salt with the right values must not verify: the committed keyed hashes bind the salt.
  if (kind === "wrong-salt") writeFileSync(env.SCOPESIGMA_SNAPSHOT_PRIVATE, JSON.stringify({ ...privateInput, salt: "other-salt-0123456789abcdef" }));
  const out = path.join(root, "public"); mkdirSync(out);
  const result = spawnSync(process.execPath, [builder, "--rev", rev, "--out", out], { cwd: source, encoding: "utf8", env });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("host-prefix");
  for (const value of [...Object.values(privateValues), privateSalt, "other-example-prefix", "other-salt-0123456789abcdef"]) expect(result.stderr).not.toContain(value);
});
it("refuses an old repository slug planted outside recognized hosts", () => {
  const { source, root } = fixture();
  writeFileSync(path.join(source, "unknown.txt"), `https://unknown.example/prefix/${privateValues["old-repository"].toUpperCase()}`);
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic unknown old route");
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Private repository reference remains: unknown.txt");
});
it.each(["inside-source", "relative-path", "file-symlink", "ancestor-symlink"])("refuses a private input that resolves inside the source checkout: %s", kind => {
  const { source, root, rev } = fixture();
  // Ignored, so the source checkout stays clean and the location check itself must refuse.
  writeFileSync(path.join(source, ".git/info/exclude"), "private.json\n");
  writeFileSync(path.join(source, "private.json"), JSON.stringify(privateInput), { mode: 0o600 });
  let input = path.join(source, "private.json");
  if (kind === "relative-path") input = "private.json";
  if (kind === "file-symlink") { input = path.join(root, "link.json"); symlinkSync(path.join(source, "private.json"), input); }
  if (kind === "ancestor-symlink") { symlinkSync(source, path.join(root, "alias")); input = path.join(root, "alias", "private.json"); }
  const out = path.join(root, "public"); mkdirSync(out);
  const result = spawnSync(process.execPath, [builder, "--rev", rev, "--out", out], { cwd: source, encoding: "utf8",
    env: { ...process.env, SCOPESIGMA_SNAPSHOT_PRIVATE: input } });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Private input must be outside source and snapshot");
  for (const value of [...Object.values(privateValues), privateSalt]) expect(result.stderr).not.toContain(value);
});

const formerHandle = privateValues["former-handle"];
it.each([
  ["src/feature.test.ts", `expect(calls).not.toContain("${formerHandle}");\n`],
  ["tests/e2e/fixture.ts", `const image = "${formerHandle.toUpperCase()}-operations:site";\n`],
  ["docs/operations/runbook.md", `Tag: ${formerHandle}-archive\n`],
  ["config/compose.yaml", `image: Example-Former-Handle/app\n`],
])("refuses a planted former handle case-insensitively anywhere: %s", (file, content) => {
  const tree = snapshotTree();
  const { source } = tree;
  mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
  writeFileSync(path.join(source, file), content);
  const message = scanFailure(tree);
  expect(message).toContain(`Refused private identifier remains in ${file}`);
  expect(message.toLowerCase()).not.toContain(formerHandle);
});
it.each(["binary", "path"])("refuses a planted former handle in a %s", kind => {
  const tree = snapshotTree();
  const { source } = tree;
  if (kind === "binary") writeFileSync(path.join(source, "asset.bin"), Buffer.from(`synthetic\0${formerHandle.toUpperCase()}`));
  else writeFileSync(path.join(source, `notes-${formerHandle}.txt`), "neutral\n");
  const message = scanFailure(tree);
  expect(message).toContain(kind === "binary" ? "Refused private identifier in binary asset" : "Refused private identifier in a retained path name");
  expect(message.toLowerCase()).not.toContain(formerHandle);
});
it.each(["SCOPEDELTA", "SCOPESIGMA"])("substitutes either host prefix before refusing the handle: %s", (suffix) => {
  // The real host prefix embeds the handle; substitution must remove it there while a bare handle still fails.
  const tree = snapshotTree();
  const { source, root } = tree;
  const values = { ...privateValues, "host-prefix": `${formerHandle}-scopedelta` };
  writeFileSync(path.join(root, "private.json"), JSON.stringify({ salt: privateSalt, ...values }), { mode: 0o600 });
  writeFileSync(path.join(source, "config/public-snapshot/private-identifiers.json"), JSON.stringify(policyFor(values)));
  mkdirSync(path.join(source, "src"));
  writeFileSync(path.join(source, "src/guard.test.ts"), `const live = "${formerHandle.toUpperCase()}-${suffix}-main";\n`);
  scan(tree);
  expect(readFileSync(path.join(source, "src/guard.test.ts"), "utf8")).toBe('const live = "scopesigma-site-main";\n');
  writeFileSync(path.join(source, "src/bare.ts"), `// ${formerHandle}\n`);
  expect(scanFailure(tree)).toContain("Refused private identifier remains in src/bare.ts");
});
it("redacts the former handle from diagnostics that quote paths or policy lines", () => {
  const { source, root } = fixture();
  writeFileSync(path.join(source, "config/public-snapshot/exclude.txt"), `logs/**\ndocs/operations/SITE_PRIVATE.md\nconfig/gate/former-names.json\n../${formerHandle.toUpperCase()}/**\n`);
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic unsafe exclusion");
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Unsafe exclusion: ../[refused identifier]/**");
  expect(result.stderr.toLowerCase()).not.toContain(formerHandle);
});
it.each(["public-repo", "revision"])("refuses or redacts the former handle in a %s argument", kind => {
  const { source, root, rev } = fixture();
  const out = path.join(root, "public"); mkdirSync(out);
  const args = kind === "public-repo" ? ["--rev", rev, "--public-repo", `example/${formerHandle}`] : ["--rev", `${formerHandle.toUpperCase()}-missing`];
  const result = spawnSync(process.execPath, [builder, ...args, "--out", out], { cwd: source, encoding: "utf8", env: fixtureEnv(source) });
  expect(result.status).not.toBe(0);
  if (kind === "public-repo") expect(result.stderr).toContain("Refused private identifier in --public-repo.");
  else expect(result.stderr).toContain("[refused identifier]");
  expect(result.stderr.toLowerCase()).not.toContain(formerHandle);
});

// #181: synthetic stand-ins for the retired importer contract; no real contract value appears here.
const contractFile = "docs/adr/ADR-054-legacy-importer-on-re-saved-and-original-workbooks.md";
const contractStub = "# ADR-054 — Synthetic\n\n**Status:** Superseded by [ADR-089](ADR-089-retire-legacy-workbook-import.md).\n\nRetired.\n";
function writeContract(source: string, stub: string | null = contractStub) {
  const files: Record<string, string> = {
    [contractFile]: "Hash `ABCD…EF01`, index `si=\"9\"`, table `C3:Z120`, rows `Q901`, package 55 MB.\n",
    "docs/adr/ADR-089-retire-legacy-workbook-import.md": "# ADR-089\n\n[ADR-054](ADR-054-legacy-importer-on-re-saved-and-original-workbooks.md)\n",
  };
  if (stub !== null) files[`config/public-snapshot/replace/${contractFile}`] = stub;
  for (const [file, value] of Object.entries(files)) { mkdirSync(path.dirname(path.join(source, file)), { recursive: true }); writeFileSync(path.join(source, file), value); }
}
function contractFixture(stub: string | null = contractStub) {
  const state = fixture();
  writeContract(state.source, stub);
  git(state.source, "add", "."); git(state.source, "commit", "-qm", "Synthetic superseded contract");
  return state;
}
it("publishes the superseded importer decision only as its stub, with links resolving", () => {
  const { source, root } = contractFixture();
  const out = path.join(root, "public"), result = build(source, "HEAD", out);
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(path.join(out, contractFile), "utf8")).toBe(contractStub);
  expect(readFileSync(path.join(out, "docs/adr/ADR-089-retire-legacy-workbook-import.md"), "utf8")).toContain("](ADR-054-legacy-importer-on-re-saved-and-original-workbooks.md)");
});
it.each([
  ["abbreviated hash", "ABCD…EF01"], ["abbreviated hash", "abcd...ef01"], ["shared-formula index", "si=\"9\""],
  ["cell range", "c3:z120"], ["row reference", "Q901"], ["package size", "55 MB"],
])("refuses a planted importer-contract detail in another retained file: %s %s", (category, planted) => {
  const tree = snapshotTree();
  const { source } = tree;
  writeContract(source);
  writeFileSync(path.join(source, "docs/notes.md"), `Historical note: ${planted}.\n`);
  const message = scanFailure(tree);
  expect(message).toContain(`Retired importer-contract detail (${category}) remains in docs/notes.md`);
  expect(message).not.toContain(planted);
});
it("refuses a planted importer-contract detail in a binary asset and ignores near misses", () => {
  const { source, root } = contractFixture();
  mkdirSync(path.join(source, "src"));
  writeFileSync(path.join(source, "src/near-miss.ts"), "// Q9010, XQ901, si=\"90\", 155 MB and C3:Z1200 are different values.\n");
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic near misses");
  expect(build(source, "HEAD", path.join(root, "near")).status).toBe(0);
  writeFileSync(path.join(source, "asset.bin"), Buffer.concat([Buffer.from([0, 1]), Buffer.from("Q901")]));
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic binary contract detail");
  const result = build(source, "HEAD", path.join(root, "binary"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Retired importer-contract detail (row reference) remains in asset.bin");
});
it.each(["ABCD…EF01", "abcd...ef01"])("refuses an abbreviated hash planted in a binary asset: %s", planted => {
  const tree = snapshotTree();
  const { source } = tree;
  writeContract(source);
  writeFileSync(path.join(source, "asset.bin"), Buffer.concat([Buffer.from([0, 1]), Buffer.from(planted, "utf8")]));
  const message = scanFailure(tree);
  expect(message).toContain("Retired importer-contract detail (abbreviated hash) remains in asset.bin");
});
it.each([["missing", null], ["without its superseding link", "# ADR-054\n\nRetired.\n"]])("refuses the superseded importer decision with its stub %s", (_kind, stub) => {
  const { source, root } = contractFixture(stub);
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(stub === null ? /requires its public stub/ : /must be short and link its superseding decision/);
});
it("keeps the real committed ADR-054 stub short and linked to ADR-089", () => {
  const stub = readFileSync(`config/public-snapshot/replace/${contractFile}`, "utf8");
  expect(stub.length).toBeLessThanOrEqual(1024);
  expect(stub).toMatch(/Superseded by \[ADR-089\]\(ADR-089-retire-legacy-workbook-import\.md\)/);
  expect(existsSync(contractFile)).toBe(true);
});

// #186: synthetic stand-ins for censored-workbook values; no real source value appears here.
const keyed = (passage: string) => createHmac("sha256", privateSalt).update(passage).digest("hex");
type SourceValuePolicy = { redactions?: unknown[]; allowed?: unknown[]; refusedTokens?: unknown[] };
function writeSourceValues(source: string, files: Record<string, string>, policy: SourceValuePolicy) {
  const all = { ...files, "config/public-snapshot/source-values.json": JSON.stringify(policy) };
  for (const [file, value] of Object.entries(all)) { mkdirSync(path.dirname(path.join(source, file)), { recursive: true }); writeFileSync(path.join(source, file), value); }
}
function sourceValueFixture(files: Record<string, string>, policy: SourceValuePolicy) {
  const state = fixture();
  writeSourceValues(state.source, files, policy);
  git(state.source, "add", "."); git(state.source, "commit", "-qm", "Synthetic source values");
  return state;
}
const recordText = "# ADR-900\n\nContext: synthetic source row 42 carried 17 likely hours,\n18 expected and 21 quoted hours.\n\nDecision unchanged.\n";
const redaction = { id: "S1", file: "docs/adr/ADR-900.md", category: "hours", lines: 2, hmacSha256: keyed("Context: synthetic source row 42 carried 17 likely hours,\n18 expected and 21 quoted hours."), replacement: "Context: a known type with blank size and positive explicit inputs." };
it("replaces a keyed source-value passage in the snapshot only and refuses none of the neutral text", () => {
  const { source, root } = sourceValueFixture({ "docs/adr/ADR-900.md": recordText }, { redactions: [redaction] });
  const out = path.join(root, "public"), result = build(source, "HEAD", out);
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(path.join(out, "docs/adr/ADR-900.md"), "utf8")).toBe("# ADR-900\n\nContext: a known type with blank size and positive explicit inputs.\n\nDecision unchanged.\n");
  expect(readFileSync(path.join(source, "docs/adr/ADR-900.md"), "utf8")).toBe(recordText);
  expect(readFileSync(path.join(out, "config/public-snapshot/source-values.json"), "utf8")).not.toContain("row 42");
});
it.each([
  ["drifted", recordText.replace("17 likely", "16 likely"), /S1 no longer matches its source text in docs\/adr\/ADR-900\.md/],
  ["duplicated", recordText + recordText.split("\n").slice(2, 4).join("\n") + "\n", /S1 matches more than once in docs\/adr\/ADR-900\.md/],
])("refuses a keyed redaction whose source passage is %s, without printing it", (_kind, text, message) => {
  const { source, root } = sourceValueFixture({ "docs/adr/ADR-900.md": text }, { redactions: [redaction] });
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(message);
  expect(result.stderr).not.toContain("row 42");
});
it.each([
  ["a missing file", { ...redaction, file: "docs/adr/ADR-901.md" }, /targets a file that is not retained as-is/],
  ["an omitted file", { ...redaction, file: "logs/private.md" }, /targets a file that is not retained as-is/],
  ["an unknown category", { ...redaction, category: "colour" }, /require a unique id, exact file, category/],
  ["a non-keyed passage", { ...redaction, hmacSha256: "row 42" }, /require a unique id, exact file, category/],
])("refuses a malformed source-value redaction: %s", (_kind, entry, message) => {
  const { source, root } = sourceValueFixture({ "docs/adr/ADR-900.md": recordText }, { redactions: [entry] });
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(message);
});
it.each([
  ["cell range", "the selection block XP901:XP914"], ["cell range", "range c3:z120"], ["row reference", "the sum in XQ901"],
  ["source row", "Current source row 9071"], ["source row", "workbook rows 12"], ["source row", "authoritative row 9"],
  ["source count", "The source has 9,999 scope items"], ["source count", "the workbook lists 8,888 work packages"],
  ["source count", "The source lists 7,777\nwork packages"], ["source count", "The source lists 7,777\r\nwork\r\npackages"],
  ["source count", `The source, ${"as approved for the parity review and rechecked by the owner, ".repeat(5)}\nhas 9,999 scope items`],
])("refuses a planted source-workbook value in a retained record: %s %s", (category, planted) => {
  const tree = snapshotTree();
  writeSourceValues(tree.source, { "docs/notes.md": `Historical note: ${planted}.\n` }, {});
  const message = scanFailure(tree);
  expect(message).toContain(`Source-workbook value (${category}) remains in docs/notes.md`);
  expect(message).not.toContain(planted);
});
it.each([
  ["docs/notes.md", Buffer.concat([Buffer.from("Current source row 9071\n"), Buffer.from([0])])],
  ["docs/notes.txt", Buffer.concat([Buffer.from("Current source row 9071 "), Buffer.from([0xff, 0xfe])])],
])("refuses a retained record that is not plain UTF-8 instead of skipping the guard: %s", (file, bytes) => {
  const tree = snapshotTree();
  writeFileSync(path.join(tree.source, file), bytes);
  const message = scanFailure(tree);
  expect(message).toContain(`Retained record is not plain UTF-8 text: ${file}`);
  expect(message).not.toContain("9071");
});
it("ignores near misses, synthetic product values and source code outside retained records", () => {
  const { source, root } = sourceValueFixture({
    "docs/notes.md": "D-049, M7, F-19, W12, R11, sha256 and v0.3.0 are labels. Row 2 of this table; 3,000 work packages in the synthetic fixture; a 5,000 scope item cap.\n"
      + "Which source applies? 3,000 work packages are synthetic. Check the workbook! 12 rows were invented.\n"
      + "| source | 40 rows |\n\nThe source paragraph ends at 9\n\nwork packages begin a new paragraph.\n"
      + "The source paragraph ends here\n\nand 40 work packages belong to the next one.\n"
      + "The source paragraph ends at 9\r\n\r\nwork packages begin a new paragraph.\r\n",
    "src/legacy.ts": "// XQ901 and XP901:XP914 stay out of the record guard in source files.\n",
    "docs/poster.html": "<path d=\"M509 L693\"/>\n",
  }, {});
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status, result.stderr).toBe(0);
});
it("allows only explicit, reasoned file/literal exceptions and refuses stale ones", () => {
  const allowed = [{ file: "docs/notes.md", literal: "#B60205", reason: "Hex colour of an issue label, not a cell reference." }];
  const files = { "docs/notes.md": "Label colour #B60205.\n", "docs/other.md": "Other colour #B60205.\n" };
  const ok = sourceValueFixture({ "docs/notes.md": files["docs/notes.md"] }, { allowed });
  expect(build(ok.source, "HEAD", path.join(ok.root, "public")).status).toBe(0);
  const elsewhere = sourceValueFixture(files, { allowed });
  const refused = build(elsewhere.source, "HEAD", path.join(elsewhere.root, "public"));
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain("Source-workbook value (row reference) remains in docs/other.md");
  const stale = sourceValueFixture({ "docs/notes.md": "No colour.\n" }, { allowed });
  expect(build(stale.source, "HEAD", path.join(stale.root, "public")).stderr).toContain("Stale source-value allowance in docs/notes.md");
  const notRecord = sourceValueFixture({ "src/colour.ts": "// #B60205\n" }, { allowed: [{ ...allowed[0], file: "src/colour.ts" }] });
  expect(build(notRecord.source, "HEAD", path.join(notRecord.root, "public")).stderr).toContain("Stale source-value allowance in src/colour.ts");
  const inLargerToken = sourceValueFixture({ "docs/notes.md": "Checksums in SHA256SUMS.\n" }, { allowed: [{ file: "docs/notes.md", literal: "SHA256", reason: "Algorithm name." }] });
  expect(build(inLargerToken.source, "HEAD", path.join(inLargerToken.root, "public")).stderr).toContain("Stale source-value allowance in docs/notes.md");
  const unwrapped = sourceValueFixture({ "docs/notes.md": "See [B60205 record](../logs/private.md).\n" }, { allowed: [{ file: "docs/notes.md", literal: "[B60205 record]", reason: "Label of a link to an omitted record." }] });
  expect(build(unwrapped.source, "HEAD", path.join(unwrapped.root, "public")).stderr).toContain("Source-workbook value (row reference) remains in docs/notes.md");
  // Liveness is judged on the final text: an allowance whose literal a redaction removes is stale.
  const redacted = sourceValueFixture({ "docs/notes.md": files["docs/notes.md"] }, { allowed, redactions: [{ id: "S2", file: "docs/notes.md", category: "other", lines: 1, hmacSha256: keyed("Label colour #B60205."), replacement: "Label colour removed." }] });
  expect(build(redacted.source, "HEAD", path.join(redacted.root, "public")).stderr).toContain("Stale source-value allowance in docs/notes.md");
  const needless = sourceValueFixture({ "docs/notes.md": "Plain words.\n" }, { allowed: [{ file: "docs/notes.md", literal: "Plain", reason: "Not refused anyway." }] });
  expect(build(needless.source, "HEAD", path.join(needless.root, "public")).stderr).toContain("a literal that the guard would refuse");
});
it("keeps the real committed source-value policy keyed, categorized and pointed at existing records", () => {
  const policy = JSON.parse(readFileSync("config/public-snapshot/source-values.json", "utf8")) as { redactions: { id: string; file: string; category: string; lines: number; hmacSha256: string; replacement: string }[]; allowed: { file: string; literal: string; reason: string }[]; refusedTokens: { id: string; category: string; shape: string; hmacSha256: string }[] };
  expect(policy.redactions.length).toBeGreaterThan(0);
  expect(new Set(policy.redactions.map(entry => entry.id)).size).toBe(policy.redactions.length);
  for (const entry of policy.redactions) {
    expect(existsSync(entry.file), entry.id).toBe(true);
    expect(entry.hmacSha256, entry.id).toMatch(/^[a-f0-9]{64}$/);
    expect(["row-ref", "cell-range", "hours", "count", "sheet-size", "defined-name", "digest", "demo-name", "other"], entry.id).toContain(entry.category);
  }
  for (const entry of policy.allowed) {
    expect(readFileSync(entry.file, "utf8"), entry.file).toContain(entry.literal);
    expect(entry.reason.trim().length).toBeGreaterThan(0);
  }
  // #203: the former demo name and the full ADR-020 digests are refused by keyed hash only.
  expect(policy.refusedTokens.map(entry => `${entry.category}:${entry.shape}`).sort()).toEqual(["demo-name:name-initial", "digest:sha256", "digest:sha256", "digest:sha256"]);
  for (const entry of policy.refusedTokens) expect(entry.hmacSha256, entry.id).toMatch(/^[a-f0-9]{64}$/);
});

// #203: synthetic stand-ins for the former demo name and a source digest; no real value appears here.
const syntheticName = "Zed Q.", syntheticDigest = "0123456789abcdef".repeat(4);
const tokenKey = (value: string) => createHmac("sha256", privateSalt).update(value).digest("hex");
const refusedTokens = [
  { id: "T1", category: "demo-name", shape: "name-initial", hmacSha256: tokenKey("zed q.") },
  { id: "T2", category: "digest", shape: "sha256", hmacSha256: tokenKey(syntheticDigest) },
];
it.each([
  ["docs/notes.md", `Change Set by ${syntheticName} today.\n`, "demo-name T1"],
  ["docs/poster.html", "<li>ZED\n  q. · SCOPE-03</li>\n", "demo-name T1"],
  ["src/seed.ts", `ensureLocalUser({ name: "${syntheticName}" });\n`, "demo-name T1"],
  ["tests/fixture.test.ts", `const digest = "${syntheticDigest.toUpperCase()}";\n`, "digest T2"],
  ["docs/adr/ADR-900.md", `Package SHA-256 \`${syntheticDigest}\`.\n`, "digest T2"],
  ["docs/gallery.md", "![poster](img/Zed Q.png)\n", "demo-name T1"],
  ["docs/entity.html", "<span>Zed&nbsp;Q.</span>\n", "demo-name T1"],
  ["docs/numeric.html", "<span>Zed&#160;Q&#46;</span> <b>Zed&#x20;q&period;</b>\n", "demo-name T1"],
  ["docs/letters.html", "<span>&#90;ed Q.</span>\n", "demo-name T1"],
  ["docs/padded.html", "<span>Zed&#00000032;Q.</span> and Zed&#x0000020;Q&#x0002E;\n", "demo-name T1"],
  ["docs/alias.html", "<span>Zed&NonBreakingSpace;Q.</span>\n", "demo-name T1"],
  ["docs/split.html", "<span>Zed</span> <span>Q.</span>\n", "demo-name T1"],
  ["docs/invisible.html", "<span>Ze&#8203;d&shy; Q.</span>\n", "demo-name T1"],
  ["docs/break.html", "<p>Zed<br>Q.</p>\n", "demo-name T1"],
  ["docs/emphasis.md", "By **Zed** Q. and _Zed_ `Q.`\n", "demo-name T1"],
  ["docs/escaped.md", "By Zed Q\\. today.\n", "demo-name T1"],
  ["docs/fullwidth-name.md", "By Ｚｅｄ Ｑ． today.\n", "demo-name T1"],
  ["docs/fullwidth-digest.md", `${syntheticDigest.replace(/[0-9a-f]/g, char => String.fromCharCode(char.charCodeAt(0) + 0xfee0))}\n`, "digest T2"],
])("refuses a planted refused value in any retained file without printing it: %s", (file, text, label) => {
  const tree = snapshotTree();
  writeSourceValues(tree.source, { [file]: text }, { refusedTokens });
  const message = scanFailure(tree);
  expect(message).toContain(`Refused value (${label}) remains in ${file}`);
  expect(message).not.toContain(syntheticDigest); expect(message).not.toContain(syntheticName);
});
it("refuses a decomposed spelling of a synthetic refused name", () => {
  const normalizedName = "Zéd Q.";
  const tokens = [{ ...refusedTokens[0], hmacSha256: tokenKey(normalizedName.toLowerCase()) }];
  const { source, root } = sourceValueFixture({ "docs/decomposed.md": `By ${normalizedName.normalize("NFD")} today.\n` }, { refusedTokens: tokens });
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Refused value (demo-name T1) remains in docs/decomposed.md");
  expect(result.stderr).not.toContain(normalizedName);
  expect(result.stderr).not.toContain(normalizedName.normalize("NFD"));
});
it("refuses a planted refused digest in a binary asset", () => {
  const { source, root } = sourceValueFixture({}, { refusedTokens });
  writeFileSync(path.join(source, "docs/digest.bin"), Buffer.concat([Buffer.from([0, 0xff]), Buffer.from(syntheticDigest), Buffer.from([0])]));
  git(source, "add", "."); git(source, "commit", "-qm", "Synthetic binary digest");
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Refused value (digest T2) remains in binary asset (regenerate it): docs/digest.bin");
  expect(result.stderr).not.toContain(syntheticDigest);
});
it("refuses a planted refused value in a binary asset and in a path name", () => {
  const state = sourceValueFixture({}, { refusedTokens });
  writeFileSync(path.join(state.source, "docs/poster.pdf"), Buffer.concat([Buffer.from([0, 0xff]), Buffer.from(`/Title (${syntheticName})`), Buffer.from([0])]));
  git(state.source, "add", "."); git(state.source, "commit", "-qm", "Synthetic binary name");
  const binary = build(state.source, "HEAD", path.join(state.root, "public"));
  expect(binary.status).not.toBe(0);
  expect(binary.stderr).toContain("Refused value (demo-name T1) remains in binary asset (regenerate it): docs/poster.pdf");
  const image = sourceValueFixture({ [`docs/img/${syntheticName}png`]: "Plain.\n" }, { refusedTokens });
  const imageResult = build(image.source, "HEAD", path.join(image.root, "public"));
  expect(imageResult.status).not.toBe(0);
  expect(imageResult.stderr).toContain("Refused value (demo-name T1) in a retained path name.");
  expect(imageResult.stderr).not.toContain(syntheticName);
  const named = sourceValueFixture({ [`docs/${syntheticDigest}.md`]: "Plain.\n" }, { refusedTokens });
  const result = build(named.source, "HEAD", path.join(named.root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Refused value (digest T2) in a retained path name.");
  expect(result.stderr).not.toContain(syntheticDigest);
});
it("publishes near misses of refused values and redacts a keyed digest passage in the snapshot only", () => {
  const record = `# ADR-900\n\nPackage SHA-256\n\`${syntheticDigest}\`.\n`;
  const { source, root } = sourceValueFixture({
    "docs/adr/ADR-900.md": record,
    "docs/notes.md": `Zed Quinn, Zed Qa., Zedd Q. and René U. are fine; so is ${syntheticDigest.slice(0, 12)}… and ${"f".repeat(64)}.\n`,
  }, { refusedTokens, redactions: [{ id: "D1", file: "docs/adr/ADR-900.md", category: "digest", lines: 2, hmacSha256: keyed(`Package SHA-256\n\`${syntheticDigest}\`.`), replacement: "The package digest stays in the private record." }] });
  const out = path.join(root, "public"), result = build(source, "HEAD", out);
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(path.join(out, "docs/adr/ADR-900.md"), "utf8")).toBe("# ADR-900\n\nThe package digest stays in the private record.\n");
  expect(readFileSync(path.join(source, "docs/adr/ADR-900.md"), "utf8")).toBe(record);
});
it.each([
  ["an unknown shape", { ...refusedTokens[0], shape: "word" }],
  ["an unknown category", { ...refusedTokens[0], category: "colour" }],
  ["a plain value instead of a keyed hash", { ...refusedTokens[0], hmacSha256: "zed q." }],
  ["an extra field", { ...refusedTokens[0], value: "zed q." }],
  ["a duplicate id", { ...refusedTokens[1], id: "T1" }],
])("refuses a malformed refused-token policy: %s", (_kind, entry) => {
  const { source, root } = sourceValueFixture({ "docs/notes.md": "Plain.\n" }, { refusedTokens: [refusedTokens[0], entry] });
  const result = build(source, "HEAD", path.join(root, "public"));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Refused tokens require a unique id, a category, a known shape and a keyed hash");
});
