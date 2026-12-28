#!/usr/bin/env node
// Checks relative links in the repository's documents (`pnpm docs:links`). Dependency-free.
// - Markdown (.md): relative file links, reference definitions and `#anchors`
//   (GitHub heading slugs plus explicit `id`/`name` attributes); links in code are ignored.
// - HTML (.html): relative `href` and `src` values (file existence, and `#anchors` into HTML ids).
// The shipped installation guide checks public repository file links against this tree
// and rejects GitHub repository references outside the public project.
// Other external links and root-absolute paths are ignored.
// Files come from `git ls-files`; without Git (for example in the quality container, whose
// build context excludes .git) it walks the tree and skips ignored build/output directories.
// Every document is checked whatever its size; inline `<script>` contents are ignored, but the
// opening tag stays, so a relative `src` is checked.
// Historical logs/** links may use pre-#69 layout paths; validate their current destinations.
// `--self-test` runs the checker on small fixtures and fails unless broken links are reported
// (`pnpm docs:links` runs it first). `--root <dir>` checks another tree (walked, never Git).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sourceRepository } from "../release/build-public-snapshot.mjs";
import { escapeRegExpSource, SOURCE_REPOSITORY_URL } from "../../src/shared/product-name.ts";

const installGuide = "scripts/release/INSTALL.md";
const publicRepository = new URL(SOURCE_REPOSITORY_URL).pathname.slice(1);
const privateRepository = sourceRepository.toLowerCase() !== publicRepository.toLowerCase()
  ? sourceRepository.toLowerCase() : null;

const scriptPath = new URL(import.meta.url).pathname;
const args = process.argv.slice(2);
if (args.includes("--self-test")) selfTest();
const rootArgument = args.indexOf("--root");
const explicitRoot = rootArgument >= 0 ? args[rootArgument + 1] : undefined;
if (rootArgument >= 0 && !explicitRoot) { console.error("docs:links: --root needs a directory."); process.exit(2); }
const root = explicitRoot ? path.resolve(explicitRoot) : path.resolve(path.dirname(scriptPath), "../..");
const isRepository = !explicitRoot;

/** Runs the checker on fixtures: a clean tree must pass, each broken link must fail by name. */
function selfTest() {
  const cases = [
    { name: "clean", files: { "a.md": "[b](b.html#top)\n", "b.html": "<p id=\"top\"></p><script src=\"x.js\"></script>\n", "x.js": "" }, fails: [] },
    { name: "immutable handoff moved link", files: {
      "logs/handoff/HANDOFF_HISTORY_test.md": "[record](2026-11-01/old.md)\n[raw](2026-11-01/raw.png)\n",
      "logs/MOVED.tsv": "old_path\tnew_location\nreports/delivery/2026-11-01/old.md\tlogs/delivery/2026-11.md#record\nreports/delivery/2026-11-01/raw.png\tdropped\n",
      "logs/delivery/2026-11.md": '<a id="record"></a>\n',
    }, fails: [] },
    { name: "immutable handoff broken destination", files: {
      "logs/handoff/HANDOFF_HISTORY_test.md": "[record](2026-11-01/old.md)\n",
      "logs/MOVED.tsv": "old_path\tnew_location\nreports/delivery/2026-11-01/old.md\tlogs/delivery/missing.md#record\n",
    }, fails: ["logs/handoff/HANDOFF_HISTORY_test.md:1: 2026-11-01/old.md -> MOVED.tsv logs/delivery/missing.md#record (target does not exist)"] },
    { name: "immutable handoff link neither moved nor present", files: {
      "logs/handoff/HANDOFF_HISTORY_test.md": "[gone](2026-11-01/gone.md)\n",
      "logs/MOVED.tsv": "old_path\tnew_location\n",
    }, fails: ["logs/handoff/HANDOFF_HISTORY_test.md:1: 2026-11-01/gone.md (target does not exist)"] },
    { name: "historical repository layout links", files: {
      "logs/delivery/2026-11.md": "[design](../../DESIGN.md#rules)\n[product](../../PRODUCT.md)\n",
      "logs/handoff/HANDOFF_HISTORY_test.md": "[intake](../../templates/ai-project-intake/README.md)\n",
      "docs/DESIGN.md": "# Rules\n", "docs/PRODUCT.md": "Product\n", "docs/templates/ai-project-intake/README.md": "Intake\n",
    }, fails: [] },
    { name: "historical layout destination still checked", files: {
      "logs/delivery/2026-11.md": "[design](../../DESIGN.md#missing)\n[product](../../PRODUCT.md)\n",
      "docs/DESIGN.md": "# Rules\n",
    }, fails: ["logs/delivery/2026-11.md:1: ../../DESIGN.md#missing (anchor #missing not found)",
      "logs/delivery/2026-11.md:2: ../../PRODUCT.md (target does not exist)"] },
    { name: "handoff must use current layout paths", files: {
      "docs/DEVELOPMENT_HANDOFF.md": "[design](../DESIGN.md)\n[intake](../templates/ai-project-intake/README.md)\n",
      "docs/DESIGN.md": "Design\n", "docs/templates/ai-project-intake/README.md": "Intake\n",
    }, fails: ["docs/DEVELOPMENT_HANDOFF.md:1: ../DESIGN.md (target does not exist)",
      "docs/DEVELOPMENT_HANDOFF.md:2: ../templates/ai-project-intake/README.md (target does not exist)"] },
    { name: "live layout links must use current paths", files: {
      "docs/live.md": "[design](../DESIGN.md)\n[intake](../templates/example.json)\n",
      "docs/DESIGN.md": "Design\n", "docs/templates/example.json": "{}\n",
    }, fails: ["docs/live.md:1: ../DESIGN.md (target does not exist)", "docs/live.md:2: ../templates/example.json (target does not exist)"] },
    { name: "missing script src", files: { "page.html": "<script src=\"missing.js\">\nconst a = '<a href=\"ignored.html\">';\n</script>\n" },
      fails: ["page.html:1: missing.js (target does not exist)"] },
    { name: "retired source citations remain historical", files: { "logs/delivery/record.md": "[old](../../docs/legacy/LEGACY_EXCEL_MAPPING.md)\n" }, fails: [] },
    { name: "historical logs may cite removed implementation", files: { "logs/delivery/record.md": "[old](../../src/retired/adapter.ts)\n" }, fails: [] },
    { name: "current docs must resolve implementation", files: { "current.md": "[broken](src/retired/adapter.ts)\n" }, fails: ["current.md:1: src/retired/adapter.ts (target does not exist)"] },
    { name: "current docs cannot cite retired source", files: { "current.md": "[old](docs/legacy/LEGACY_EXCEL_MAPPING.md)\n" }, fails: ["current.md:1: docs/legacy/LEGACY_EXCEL_MAPPING.md (target does not exist)"] },
    { name: "missing markdown target", files: { "a.md": "[x](gone.md)\n" }, fails: ["a.md:1: gone.md (target does not exist)"] },
    { name: "shipped guide public links", files: {
      [installGuide]: `[reference](${SOURCE_REPOSITORY_URL}/blob/main/docs/reference.md#setup)\n`
        + `[releases](${SOURCE_REPOSITORY_URL}/releases)\n`,
      "docs/reference.md": "# Setup\n",
    }, fails: [] },
    { name: "shipped guide broken and private links", files: {
      [installGuide]: `[missing](${SOURCE_REPOSITORY_URL}/blob/main/docs/gone.md)\n`
        + `[setup]: ${SOURCE_REPOSITORY_URL}/blob/main/docs/reference.md#gone\n`
        + "<https://github.com/example/internal/releases>\n"
        + "See https://raw.githubusercontent.com/example/internal/main/guide.md.\n",
      "docs/reference.md": "# Setup\n",
      "other.md": "[outside the guide](https://github.com/example/internal/releases)\n",
    }, fails: [
      `${installGuide}:1: ${SOURCE_REPOSITORY_URL}/blob/main/docs/gone.md (target does not exist)`,
      `${installGuide}:2: ${SOURCE_REPOSITORY_URL}/blob/main/docs/reference.md#gone (anchor #gone not found)`,
      `${installGuide}:3: https://github.com/example/internal/releases (repository is outside the public project)`,
      `${installGuide}:4: https://raw.githubusercontent.com/example/internal/main/guide.md. (repository is outside the public project)`,
    ] },
  ];
  if (privateRepository) {
    const examples = [
      `gh release download -R ${privateRepository.toUpperCase()}`,
      `gh issue list -R${privateRepository}`,
      `gh issue list --repo=${privateRepository}`,
      `gh api repos/${privateRepository}/releases/latest`,
      `![Release](https://img.shields.io/github/v/release/${privateRepository})`,
      `gh api repos%2f${encodeURIComponent(privateRepository)}%2Freleases/latest?per_page=1`,
      `gh api repos/${privateRepository.replace(/^./, letter => "%" + letter.charCodeAt(0).toString(16))}/releases %bad`,
      `git clone 'git@github.com:${privateRepository}'`,
      `See "${privateRepository}#readme".`,
      `See ${privateRepository}?tab=readme.`,
      `See ${privateRepository}.`,
      `_${privateRepository}_`,
      `__${privateRepository}__`,
      `${privateRepository}.git`,
      `**${privateRepository}**`,
      `*${privateRepository}*`,
      "`" + privateRepository + "`",
      `[${privateRepository}]`,
      `<${privateRepository}>`,
      `|${privateRepository}|`,
    ];
    const ssh = `github.com:${privateRepository}.git`;
    const guide = ["```bash", ...examples.slice(0, 2), "```", ...examples.slice(2, -1), "| Repository |", "| --- |", examples.at(-1), `git clone 'git@${ssh}'`, ""];
    cases.push({
      name: "shipped guide private repository in Markdown, commands and URL paths",
      files: { [installGuide]: guide.join("\n") },
      fails: [
        ...examples.map(example => `${installGuide}:${guide.indexOf(example) + 1}: private repository slug`),
        `${installGuide}:${guide.length - 1}: ${ssh} (repository is outside the public project)`,
      ],
    }, {
      name: "shipped guide near matches are separate repositories",
      files: { [installGuide]: `See ${privateRepository}-extra, ${privateRepository}.mirror, ${privateRepository}.extra, ${privateRepository}_extra and x${privateRepository}.\n` },
      fails: [],
    });
  }
  const failures = [];
  for (const testCase of cases) {
    const directory = mkdtempSync(path.join(os.tmpdir(), "docs-links-self-test-"));
    try {
      for (const [file, content] of Object.entries(testCase.files)) {
        mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
        writeFileSync(path.join(directory, file), content);
      }
      const run = spawnSync(process.execPath, [scriptPath, "--root", directory], { encoding: "utf8" });
      const expectedStatus = testCase.fails.length ? 1 : 0;
      if (run.status !== expectedStatus) failures.push(`${testCase.name}: exit ${run.status}, expected ${expectedStatus}\n${run.stdout}${run.stderr}`);
      for (const line of testCase.fails) if (!run.stderr.includes(line)) failures.push(`${testCase.name}: missing report "${line}"\n${run.stderr}`);
      if (/ignored\.html/.test(run.stderr)) failures.push(`${testCase.name}: script contents were checked\n${run.stderr}`);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }
  if (failures.length) { console.error(failures.join("\n")); console.error(`docs:links self-test FAIL: ${failures.length} problem(s).`); process.exit(1); }
  console.log(`docs:links self-test PASS: ${cases.length} cases.`);
  process.exit(0);
}


const skipDirectories = new Set([".git", "node_modules", ".next", ".pnpm-store", ".stryker-tmp", ".tmp", "coverage",
  "playwright-report", "test-results", ".server-hooks", "__pycache__"]);

function listFiles() {
  try {
    if (!isRepository) throw new Error("explicit root: walk the tree");
    return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 })
      .split("\0").filter(Boolean).filter(file => existsSync(path.join(root, file)));
  } catch {
    const files = [];
    const walk = relative => {
      for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
        const child = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (skipDirectories.has(entry.name) || child === "reports/private" || child === "reports/mutation" || entry.name.startsWith(".recovery-worker")) continue;
          walk(child);
        } else if (entry.isFile()) files.push(child);
      }
    };
    walk("");
    return files;
  }
}

const files = listFiles();
const fileSet = new Set(files);
const directorySet = new Set();
for (const file of files) for (let d = path.posix.dirname(file); d !== "."; d = path.posix.dirname(d)) directorySet.add(d);

/** GitHub-style heading slug. */
function slug(text) {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, match => (match === "_" ? "_" : ""))
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/** Removes fenced code blocks and inline code, keeping line structure. */
function stripCode(markdown, inline = true) {
  const lines = markdown.split("\n");
  let fence = null;
  return lines.map(line => {
    const open = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      const close = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      return "";
    }
    if (open) { fence = open[1]; return ""; }
    return inline ? line.replace(/(`+)(?:(?!\1).)+?\1/g, "") : line;
  }).join("\n");
}

const anchorCache = new Map();
function anchorsOf(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const anchors = new Set();
  const text = readFileSync(path.join(root, file), "utf8");
  for (const match of text.matchAll(/\b(?:id|name)\s*=\s*["']([^"']+)["']/g)) anchors.add(match[1]);
  if (file.endsWith(".md")) {
    const counts = new Map();
    for (const line of stripCode(text, false).split("\n")) {
      const heading = line.match(/^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/);
      if (!heading) continue;
      const base = slug(heading[1]);
      const seen = counts.get(base) ?? 0;
      counts.set(base, seen + 1);
      anchors.add(seen ? `${base}-${seen}` : base);
    }
  }
  anchorCache.set(file, anchors);
  return anchors;
}

const movedTable = path.join(root, "logs/MOVED.tsv");
const movedRecords = new Map(existsSync(movedTable)
  ? readFileSync(movedTable, "utf8").trimEnd().split("\n").slice(1).map(row => row.split("\t")) : []);
const layoutMoves = [["DESIGN.md", "docs/DESIGN.md"], ["PRODUCT.md", "docs/PRODUCT.md"], ["templates", "docs/templates"]];
const problems = [];
function check(source, raw, line, report = `${source}:${line}: ${raw}`) {
  const target = raw.trim().replace(/^<|>$/g, "");
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//") || target.startsWith("/")) return;
  if (target.includes("${") || target.includes("{{")) return; // template placeholders in generators
  const [pathPart, ...rest] = target.split("#");
  const anchor = rest.join("#");
  let decoded = pathPart.replace(/\?.*$/, "");
  try { decoded = decodeURIComponent(decoded); } catch { /* keep raw */ }
  let resolved = decoded ? path.posix.normalize(path.posix.join(path.posix.dirname(source), decoded)).replace(/\/$/, "") : source;
  // Handoff archives moved byte-for-byte under #43. Resolve their original links
  // in the original directory, then validate the corresponding MOVED.tsv target.
  if (source.startsWith("logs/handoff/HANDOFF_HISTORY_")) {
    const historical = decoded ? path.posix.normalize(path.posix.join("reports/delivery", decoded)) : source;
    const moved = movedRecords.get(historical);
    if (moved === "dropped") return; // immutable citation: artifact remains in Git history
    if (moved) {
      const [destination, fragment] = moved.split("#");
      return check("logs/MOVED.tsv", `../${destination}${fragment ? `#${fragment}` : ""}`, line, `${source}:${line}: ${raw} -> MOVED.tsv ${moved}`);
    }
    resolved = historical;
  }
  // #69 preserves the historical logs/** records byte-for-byte. Only they may cite the
  // old layout; every other document, the handoff included, must use current paths.
  if (source.startsWith("logs/")
    && !fileSet.has(resolved) && !directorySet.has(resolved)) {
    const move = layoutMoves.find(([before]) => resolved === before || resolved.startsWith(`${before}/`));
    if (move) resolved = move[1] + resolved.slice(move[0].length);
  }
  // #75 withdraws source-derived evidence from HEAD. Immutable historical logs may
  // cite those artifacts in private Git history; current documents must not do so.
  if (source.startsWith("logs/") && (resolved.startsWith("docs/legacy/")
    || /^docs\/templates\/legacy_expected_.*\.csv$/.test(resolved)
    || resolved === "src/domain/calculators/independent-goldens.test.ts"
    || resolved === "docs/archive/M5_SOURCE_REVIEW_GUIDE.md"
    || resolved === "docs/templates/formula_inventory_template.md"
    || resolved === "docs/templates/work_package_mapping_template.csv"
    || resolved === "reports/m5/real-project-verification-2026-10-03.json")) return;
  // Historical delivery records retain links to source removed by later tickets.
  // Current documentation must still resolve every source link against this tree.
  if (source.startsWith("logs/") && resolved.startsWith("src/") && !fileSet.has(resolved)) return;
  let reason = null;
  if (resolved.startsWith("..")) reason = "points outside the repository";
  else if (!fileSet.has(resolved) && !directorySet.has(resolved) && resolved !== "") reason = "target does not exist";
  else if (anchor && fileSet.has(resolved) && /\.(md|html?)$/.test(resolved) && !anchorsOf(resolved).has(anchor)
    && !anchorsOf(resolved).has(decodeURIComponentSafe(anchor))) reason = `anchor #${anchor} not found`;
  if (!reason) return;
  problems.push(`${report} (${reason})`);
}
function decodeURIComponentSafe(value) { try { return decodeURIComponent(value); } catch { return value; } }

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

function checkInstallGuide(text) {
  // Inspect the shipped text itself, including autolinks, references and CLI examples.
  if (privateRepository) {
    const pattern = new RegExp(
      `(?:(?<![A-Za-z0-9-])|(?<=-R|--repo=))${escapeRegExpSource(privateRepository)}(?:\\.git)?(?![A-Za-z0-9-]|[._][A-Za-z0-9])`,
      "i",
    );
    for (const [index, line] of text.split("\n").entries()) {
      // Decode escaped bytes independently of malformed escapes elsewhere on the line.
      const decoded = line.replace(/(?:%[0-9a-f]{2})+/gi, bytes => Buffer.from(bytes.replaceAll("%", ""), "hex").toString("utf8"));
      if (pattern.test(decoded)) problems.push(`${installGuide}:${index + 1}: private repository slug`);
    }
  }
  const repositoryLinks = /\b(?:(?:https?|ssh):\/\/)?(github\.com[/:]|api\.github\.com\/repos\/|(?:raw\.githubusercontent\.com|codeload\.github\.com)\/)([\w.-]+\/[\w.-]+)([^\s<>"'`()\[\]]*)/gi;
  for (const match of text.matchAll(repositoryLinks)) {
    const [link, host, repository, route] = match;
    const line = lineOf(text, match.index);
    const report = `${installGuide}:${line}: ${link}`;
    if (repository.replace(/\.git$/i, "").toLowerCase() !== publicRepository.toLowerCase()) {
      problems.push(`${report} (repository is outside the public project)`);
      continue;
    }

    const mainFile = host.toLowerCase() === "github.com/" ? /^\/blob\/main\/(.*)$/.exec(route) : null;
    if (mainFile) {
      const target = mainFile[1];
      const file = decodeURIComponentSafe(target.split(/[?#]/, 1)[0]);
      if (!fileSet.has(file)) problems.push(`${report} (target does not exist)`);
      else check(installGuide, `../../${target}`, line, report);
    }
  }
}
let checkedFiles = 0;
for (const file of files) {
  const isMarkdown = file.endsWith(".md");
  const isHtml = /\.html?$/.test(file);
  if (!isMarkdown && !isHtml) continue;
  // Replacement templates are checked at their emitted paths by the snapshot builder.
  if (file.startsWith("config/public-snapshot/replace/")) continue;
  checkedFiles++;
  const original = readFileSync(path.join(root, file), "utf8");
  if (file === installGuide) checkInstallGuide(original);
  const text = isMarkdown ? stripCode(original) : original.replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi,
    (_, open, body, close) => open + body.replace(/[^\n]/g, " ") + close);
  if (isMarkdown) {
    for (const m of text.matchAll(/!?\[(?:[^\][]|\[[^\]]*\])*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g)) check(file, m[1], lineOf(text, m.index));
    for (const m of text.matchAll(/^\s{0,3}\[[^\]]+\]:\s*(\S+)/gm)) check(file, m[1], lineOf(text, m.index));
  }
  for (const m of text.matchAll(/<[a-z][^>]*?\s(?:href|src)\s*=\s*["']([^"']*)["']/gi)) check(file, m[1], lineOf(text, m.index));
}

if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`\ndocs:links FAIL: ${problems.length} problem(s) in ${checkedFiles} documents.`);
  process.exit(1);
}
console.log(`docs:links PASS: ${checkedFiles} documents, no broken checked links.`);
