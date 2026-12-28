#!/usr/bin/env node
// Dependency-free publication boundary: policy is read from the requested committed tree.
import { execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { formerNamePolicyPath } from "../dev/check-former-names.mjs";

const identity = { name: "René Ullrich", email: "15967866+rene-ullrich@users.noreply.github.com" };
const sourceRepository = "Ullrich-Labs/ScopeSigma";
export { sourceRepository };
let canonicalRepositories = [sourceRepository];
const defaultPublicRepository = "Ullrich-Labs/ScopeSigma";
const isSourceOrTest = file => file.startsWith("src/") || file.startsWith("tests/") || /\.(?:test|spec)\.[^/]+$/.test(file);
const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Explicit host forms; source/test fixtures are never rewritten. Unknown forms
// are caught independently by the private-slug substring check below.
const repositoryHosts = [
  { kind: "GitHub web", prefix: "(?:https?://)?github\\.com/" },
  { kind: "GitHub API", prefix: "(?:https?://)?api\\.github\\.com/repos/" },
  { kind: "Raw file", prefix: "(?:https?://)?raw\\.githubusercontent\\.com/" },
  { kind: "Shields badge", prefix: "(?:https?://)?img\\.shields\\.io/github/(?:[A-Za-z0-9_-]+/){1,3}" },
  { kind: "SSH clone", prefix: "(?:git@)?github\\.com:" },
];
const repositoryRules = () => canonicalRepositories.flatMap(repository => [
  ...repositoryHosts.map(host => ({ kind: host.kind,
    pattern: new RegExp(`(?<![A-Za-z0-9_.@/-])(${host.prefix})${escapePattern(repository)}(?=\\.git(?:$|[/#?\\s\"'\\x60<>()[\\]])|$|[/#?\\s\"'\\x60<>()[\\]])`, "gi"), host: true })),
  { kind: "Bare repository slug", pattern: new RegExp(`(?<![A-Za-z0-9_./-])${escapePattern(repository)}(?![A-Za-z0-9_.-])`, "gi"), host: false },
]);
let rewriteRules = [];
// Only routes with a counterpart in a fresh one-commit repository may be retargeted.
function privateRepositoryRoute(target, retainedFiles, retainedPaths) {
  for (const rule of rewriteRules) {
    if (!rule.host) continue;
    const match = new RegExp(`^${rule.pattern.source}(.*)$`, "i").exec(target);
    if (!match) continue;
    const suffix = match[2], route = suffix.replace(/^\//, "").split(/[?#]/)[0].replace(/\/$/, "");
    const comment = /#issuecomment-/i.test(suffix);
    let counterpart = false;
    const retainedTarget = (encoded, paths) => {
      try { return paths.has(path.posix.normalize(decodeURIComponent(encoded)).replace(/\/$/, "")); } catch { return false; }
    };
    if (!comment) {
      if (rule.kind === "Shields badge") counterpart = !route;
      else if (rule.kind === "SSH clone") counterpart = /^(?:\.git)?$/.test(route);
      else if (rule.kind === "Raw file") {
        const raw = /^main\/(.+)$/.exec(route);
        counterpart = !!raw && retainedTarget(raw[1], retainedFiles);
      } else {
        counterpart = /^(?:|\.git|issues|issues\/new(?:\/.*)?|releases|releases\/latest(?:\/download\/[^/]+)?)$/.test(route);
        const file = /^(blob|tree)\/main\/(.+)$/.exec(route);
        if (file) counterpart = retainedTarget(file[2], file[1] === "tree" ? retainedPaths : retainedFiles);
      }
    }
    let neutral = "private development repository reference";
    const issue = /^issues\/(\d+)(?:\/|$)/i.exec(route), pull = /^pulls?\/(\d+)(?:\/|$)/i.exec(route);
    const commit = /^commits?\/([a-f0-9]{7,})(?:\/|$)/i.exec(route);
    if (issue) neutral = `#${issue[1]} (private development tracker)`;
    else if (pull) neutral = `private pull request #${pull[1]}`;
    else if (comment) neutral = "private development tracker comment";
    else if (commit) neutral = `private commit ${commit[1].slice(0, 7)}`;
    else if (/^compare\//i.test(route)) neutral = "private development comparison";
    else if (/^releases\/tag\//i.test(route)) neutral = "private development release";
    else if (/^(?:blob|tree)\//i.test(route) || rule.kind === "Raw file") neutral = "private development file reference";
    else if (/^actions(?:\/|$)/i.test(route)) neutral = "private development workflow run";
    return { counterpart, neutral, prefix: match[1], suffix };
  }
  return null;
}
function rewriteRepositoryReferences(text, repository, retainedFiles, retainedPaths) {
  for (const rule of rewriteRules) {
    if (!rule.host) { text = text.replace(rule.pattern, repository); continue; }
    const url = new RegExp(`${rule.pattern.source}[^\\s\"'\\x60<>()\\[\\]]*`, "gi");
    text = text.replace(url, whole => {
      const trailing = /[.,;]+$/.exec(whole)?.[0] ?? "";
      const target = trailing ? whole.slice(0, -trailing.length) : whole;
      const route = privateRepositoryRoute(target, retainedFiles, retainedPaths);
      return (route.counterpart ? `${route.prefix}${repository}${route.suffix}` : route.neutral) + trailing;
    });
  }
  return text;
}
// Substitutions keep live-project guards and their tests consistent (#104 L7).
// Refused literals (#177): checked after substitution in every retained path, text and binary file.
let hostSubstitutions = [], devicePattern, refusedLiterals = [], privateSalt;
const containsAny = (text, literals) => {
  const lower = text.toLowerCase();
  return literals.some(literal => lower.includes(literal.toLowerCase()));
};
const substituteHostIdentifiers = text => hostSubstitutions.reduce((value, { literal, replacement }) =>
  value.replace(new RegExp(escapePattern(literal), "gi"), replacement), text);
const hostIdentifierIn = text => containsAny(text, hostSubstitutions.map(entry => entry.literal)) || devicePattern.test(text);
const containsPrivateRepository = text => containsAny(text, canonicalRepositories);
const refusedLiteralIn = text => containsAny(text, refusedLiterals);
// Diagnostics may quote arguments, paths, globs or Git output; never let them print a refused value.
// Errors raised before the policy is loaded fall back to the private input's refused id, best effort.
function redactRefused(text) {
  let literals = refusedLiterals;
  if (!literals.length) {
    try { const value = JSON.parse(readFileSync(process.env.SCOPESIGMA_SNAPSHOT_PRIVATE, "utf8"))?.["former-handle"]; if (typeof value === "string" && value) literals = [value]; }
    catch { /* no private input: nothing to redact */ }
  }
  return literals.reduce((value, literal) => value.replace(new RegExp(escapePattern(literal), "gi"), "[refused identifier]"), String(text));
}
function readPrivateIdentifiers(root, source, out, input) {
  canonicalRepositories = [sourceRepository];
  rewriteRules = [];
  hostSubstitutions = [];
  devicePattern = undefined;
  refusedLiterals = [];
  privateSalt = undefined;
  const required = { "host-prefix": "substitute", "device-label": "refuse-device", "old-repository": "private-repository", "former-handle": "refuse" };
  const ids = Object.keys(required).join(", ");
  let policy;
  try { policy = JSON.parse(readFileSync(path.join(root, "config/public-snapshot/private-identifiers.json"), "utf8")); }
  catch { throw new Error(`Private identifier policy required for ids: ${ids}`); }
  insist(Array.isArray(policy) && policy.length === Object.keys(required).length && Object.entries(required).every(([id, action]) =>
    policy.filter(entry => entry?.id === id && entry.action === action && typeof entry.category === "string"
      && /^[a-f0-9]{64}$/.test(entry.hmacSha256)).length === 1), `Invalid private identifier policy for ids: ${ids}`);
  insist(input, `SCOPESIGMA_SNAPSHOT_PRIVATE is required for ids: ${ids}`);
  // Compare canonical paths: a symlinked file or ancestor must not smuggle the input into the checkout or output.
  // Resolution errors are reported without the path, which may itself be private.
  let privatePath, roots;
  try { privatePath = realpathSync(path.resolve(input)); roots = [realpathSync(source), realpathSync(out)]; }
  catch { throw new Error(`Cannot read private input for ids: ${ids}`); }
  const inside = directory => { const relative = path.relative(directory, privatePath); return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)); };
  insist(!roots.some(inside), `Private input must be outside source and snapshot for ids: ${ids}`);
  let values;
  try { values = JSON.parse(readFileSync(privatePath, "utf8")); }
  catch { throw new Error(`Cannot read private input for ids: ${ids}`); }
  // Keyed hashes: the committed policy reveals nothing about guessable values without the private salt.
  const salt = values?.salt;
  insist(typeof salt === "string" && salt.length >= 16, `Missing private salt for ids: ${ids}`);
  privateSalt = salt;
  for (const entry of policy) {
    const value = values?.[entry.id];
    insist(typeof value === "string" && value.length > 0, `Missing private identifier: ${entry.id}`);
    insist(createHmac("sha256", salt).update(value.toLowerCase()).digest("hex") === entry.hmacSha256, `Private identifier hash mismatch: ${entry.id}`);
    if (entry.action === "substitute") {
      for (const literal of new Set([value, value.replace(/delta$/i, "sigma")])) {
        hostSubstitutions.push({ literal, replacement: "scopesigma-site" });
      }
    }
    if (entry.action === "private-repository") canonicalRepositories.push(value);
    if (entry.action === "refuse") refusedLiterals.push(value);
    if (entry.action === "refuse-device") devicePattern = new RegExp(`device\\s*[:=]\\s*["']?${escapePattern(value)}\\b`, "i");
  }
  rewriteRules = repositoryRules();
}
// #181: a superseded decision whose prose held a retired contract is published only as a short stub.
// Markers are derived at build time from the private original, so no contract value is committed here;
// they cover workbook values only (abbreviated hashes, shared-formula indices, cell ranges, three-digit row
// references, package sizes), not sheet, table or adapter names kept for stored provenance (ADR-089).
const contractStubs = [{ file: "docs/adr/ADR-054-legacy-importer-on-re-saved-and-original-workbooks.md", supersededBy: "ADR-089-retire-legacy-workbook-import.md" }];
const contractMarkerRules = [
  { category: "abbreviated hash", pattern: /\b[0-9A-F]{4,}…[0-9A-F]{4,}\b/g },
  { category: "shared-formula index", pattern: /\bsi="\d+"/g },
  { category: "cell range", pattern: /\b[A-Z]{1,3}\d+:[A-Z]{1,3}\d+\b/g },
  { category: "row reference", pattern: /\b[A-Z]{1,3}\d{3,}\b/g },
  { category: "package size", pattern: /\b\d+ MB\b/g },
];
function contractMarkers(tree) {
  const markers = [];
  for (const stub of contractStubs) {
    const original = path.join(tree, stub.file);
    if (!existsSync(original)) continue;
    const replacement = path.join(tree, policyRoot, "replace", stub.file);
    insist(existsSync(replacement), `Superseded contract requires its public stub: ${stub.file}`);
    const text = readFileSync(replacement, "utf8");
    insist(text.length <= 1024 && /Superseded by/.test(text) && text.includes(`](${stub.supersededBy})`), `Public stub must be short and link its superseding decision: ${stub.file}`);
    const found = new Map();
    for (const rule of contractMarkerRules) for (const value of readFileSync(original, "utf8").match(rule.pattern) ?? []) found.set(value, rule.category);
    insist(found.size > 0, `No contract markers derived from ${stub.file}; the retained-file check would be vacuous.`);
    for (const [value, category] of found) {
      const forms = value.includes("…") ? [value, value.replace("…", "...")] : [value];
      markers.push({ category, pattern: new RegExp(forms.map(form => `(?<![A-Za-z0-9])${escapePattern(form)}(?![A-Za-z0-9])`).join("|"), "i") });
    }
  }
  return markers;
}
// #186: values from the censored source workbook are removed from retained records in the snapshot only.
// Each redaction is keyed to the exact original passage by an HMAC with the private salt, so the committed
// policy holds no source value and the build fails when the passage drifts; the private sweep list explains it.
const sourceValueCategories = ["row-ref", "cell-range", "hours", "count", "sheet-size", "defined-name", "digest", "demo-name", "other"];
// #203: values the snapshot must never carry are refused by keyed hash, so the committed policy holds no value.
// Forms are NFKC-normalized before shape matching; candidates are lower-cased, spaced once and keyed with the private salt.
const refusedTokenShapes = {
  // No trailing boundary: the full stop may also start a file extension ("… Q.png").
  "name-initial": /(?<!\p{L})\p{L}+\s+\p{L}\./gu,
  sha256: /(?<![0-9A-Fa-f])[0-9A-Fa-f]{64}(?![0-9A-Fa-f])/g,
};
const refusedTokenCategories = ["demo-name", "digest"];
// Markup can hide a value that still renders, so a rendered form is scanned as well: tags removed, HTML/XML
// character references decoded (any number of leading zeroes, space aliases) and invisible characters dropped.
const namedReferences = Object.fromEntries([
  ...["nbsp", "nonbreakingspace", "ensp", "emsp", "emsp13", "emsp14", "numsp", "puncsp", "thinsp", "thinspace", "hairsp",
    "verythinspace", "veryverythinspace", "mediumspace", "thickspace", "sp"].map(name => [name, " "]),
  ["tab", "\t"], ["newline", "\n"], ["period", "."], ["shy", ""], ["zerowidthspace", ""], ["nobreak", ""], ["zwj", ""], ["zwnj", ""],
  ["negativeverythinspace", ""], ["negativethinspace", ""], ["negativemediumspace", ""], ["negativethickspace", ""], ["amp", "&"],
]);
const decodeReferences = text => text.replace(/&(?:#x0*([0-9a-f]+)|#0*(\d+)|([a-z][a-z0-9]*));?/gi, (match, hex, decimal, name) => {
  if (name !== undefined) return namedReferences[name.toLowerCase()] ?? match;
  const digits = hex ?? decimal;
  if (digits.length > 7) return match;
  const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(decimal);
  return code <= 0x10ffff ? String.fromCodePoint(code) : match;
});
// Two rendered forms: a tag joins its neighbours (inline markup inside a word) or separates them (<br>, block
// elements). Both drop Markdown backslash escapes before ASCII punctuation, emphasis and code delimiters.
const renderedForms = text => ["", " "].map(separator => decodeReferences(text.replace(/<[^<>]*>/g, separator))
  .replace(/[\u00ad\u180e\u200b-\u200f\u2060-\u2064\ufeff]/g, "")
  .replace(/\\([\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])/g, "$1").replace(/[*_~`]/g, ""));
function refusedTokenIn(text, entries) {
  if (!entries.length) return undefined;
  const direct = refusedTokenInForm(text, entries);
  if (direct) return direct;
  for (const rendered of new Set(renderedForms(text))) if (rendered !== text) { const hit = refusedTokenInForm(rendered, entries); if (hit) return hit; }
  return undefined;
}
function refusedTokenInForm(text, entries) {
  text = text.normalize("NFKC");
  for (const [shape, pattern] of Object.entries(refusedTokenShapes)) {
    const wanted = entries.filter(entry => entry.shape === shape);
    if (!wanted.length) continue;
    for (const match of text.matchAll(pattern)) {
      const hash = createHmac("sha256", privateSalt).update(match[0].toLowerCase().replace(/\s+/g, " ")).digest("hex");
      const hit = wanted.find(entry => entry.hmacSha256 === hash);
      if (hit) return hit;
    }
  }
  return undefined;
}
// Retained records (Markdown and text outside source, tests, scripts and configuration) are also refused by pattern.
const regexFinder = pattern => text => [...text.matchAll(new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`))].map(match => ({ index: match.index, length: match[0].length }));
// A count belongs to a source when both sit in one sentence of one paragraph, at any distance; soft line wraps
// count, while a blank line, a sentence end (. ! ? before whitespace) or a table cell boundary ends the sentence.
// Separators are plain whitespace, LF or CRLF line ends included; the sentence split has removed blank lines.
const countPattern = /\b(?:source|workbook|sheet)\b[\s\S]*?\b\d[\d,]*\s+(?:scope\s+items|work\s+packages|groups|rows|items|formulas|lookups|defined\s+names|sheets)\b/i;
function findSourceCounts(text) {
  const found = [], boundary = /\r?\n[ \t\r]*\n|[.!?](?=\s|$)|\|/g;
  let start = 0;
  for (const end of [...[...text.matchAll(boundary)].map(match => match.index), text.length]) {
    const sentence = text.slice(start, end), match = countPattern.exec(sentence);
    if (match) found.push({ index: start + match.index, length: match[0].length });
    start = end + 1;
  }
  return found;
}
const sourceValueRules = [
  { category: "cell range", find: regexFinder(/\b[A-Z]{1,3}\d+:[A-Z]{1,3}\d+\b/i) },
  { category: "row reference", find: regexFinder(/\b[A-Z]{1,3}\d{3,}\b/) },
  { category: "source row", find: regexFinder(/\b(?:source|workbook|authoritative|sheet|spreadsheet|excel)(?:\s+source)?\s+rows?\s+\d+/i) },
  { category: "source count", find: findSourceCounts },
];
const isRetainedRecord = file => /\.(?:md|txt)$/i.test(file) && !isSourceOrTest(file) && !/^(?:src|tests|scripts|config|drizzle)\//.test(file);
function readSourceValuePolicy(root) {
  const file = path.join(root, policyRoot, "source-values.json");
  if (!existsSync(file)) return { redactions: [], allowed: [], refusedTokens: [] };
  const policy = JSON.parse(readFileSync(file, "utf8"));
  insist(policy && typeof policy === "object" && !Array.isArray(policy) && Object.keys(policy).every(key => ["redactions", "allowed", "refusedTokens"].includes(key)), "Unknown source-value policy.");
  const safeFile = value => typeof value === "string" && value.length > 0 && !value.startsWith("/") && !value.split("/").includes("..") && !/[\\*\r\n]/.test(value);
  policy.redactions ??= []; policy.allowed ??= []; policy.refusedTokens ??= [];
  insist(Array.isArray(policy.redactions) && Array.isArray(policy.allowed) && Array.isArray(policy.refusedTokens), "Invalid source-value policy.");
  const tokenIds = new Set();
  for (const entry of policy.refusedTokens) {
    insist(entry && typeof entry.id === "string" && /^[A-Za-z0-9-]+$/.test(entry.id) && !tokenIds.has(entry.id)
      && refusedTokenCategories.includes(entry.category) && Object.hasOwn(refusedTokenShapes, entry.shape)
      && typeof entry.hmacSha256 === "string" && /^[a-f0-9]{64}$/.test(entry.hmacSha256) && Object.keys(entry).length === 4,
    "Refused tokens require a unique id, a category, a known shape and a keyed hash, and nothing else.");
    tokenIds.add(entry.id);
  }
  const ids = new Set();
  for (const entry of policy.redactions) {
    insist(entry && typeof entry.id === "string" && /^[A-Za-z0-9-]+$/.test(entry.id) && !ids.has(entry.id) && safeFile(entry.file)
      && sourceValueCategories.includes(entry.category) && Number.isInteger(entry.lines) && entry.lines >= 1 && entry.lines <= 20
      && typeof entry.hmacSha256 === "string" && /^[a-f0-9]{64}$/.test(entry.hmacSha256) && typeof entry.replacement === "string",
    "Source-value redactions require a unique id, exact file, category, line count (1-20), keyed hash and replacement.");
    ids.add(entry.id);
  }
  for (const entry of policy.allowed) insist(entry && safeFile(entry.file) && typeof entry.literal === "string" && entry.literal.length > 0
    && !/[\r\n]/.test(entry.literal) && typeof entry.reason === "string" && entry.reason.trim().length > 0 && !/[\r\n]/.test(entry.reason)
    && sourceValueRules.some(rule => rule.find(entry.literal).length > 0),
  "Source-value allowances require an exact file, a literal that the guard would refuse, and a one-line reason.");
  return policy;
}
// Errors name the redaction id and file, never the passage.
function applySourceValueRedactions(tree, redactions, retained, replaced) {
  for (const entry of redactions) {
    insist(retained.has(entry.file) && !replaced.has(entry.file), `Source-value redaction ${entry.id} targets a file that is not retained as-is: ${entry.file}`);
    const full = path.join(tree, entry.file), lines = readFileSync(full, "utf8").split("\n");
    const matches = [];
    for (let start = 0; start + entry.lines <= lines.length; start++) {
      const passage = lines.slice(start, start + entry.lines).join("\n");
      if (createHmac("sha256", privateSalt).update(passage).digest("hex") === entry.hmacSha256) matches.push(start);
    }
    insist(matches.length === 1, `Source-value redaction ${entry.id} ${matches.length ? "matches more than once" : "no longer matches its source text"} in ${entry.file}; re-sweep and re-key it.`);
    lines.splice(matches[0], entry.lines, ...entry.replacement.split("\n"));
    writeFileSync(full, lines.join("\n"));
  }
}
const isExecutableOrConfig = file => /^(?:src|tests|scripts|config)\//.test(file)
  || /\.(?:jsonc?|ya?ml|toml|ini|conf|cfg|properties|config\.[cm]?[jt]s)$/.test(file)
  || /^(?:\.env(?:\..*)?|\.gitignore|\.gitattributes|\.dockerignore|Dockerfile(?:\..*)?)$/.test(file);
const policyRoot = "config/public-snapshot";
// Do not inherit alternate object databases, signing, templates, hooks or global Git configuration.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" });
const run = (cwd, command, args, options = {}) => execFileSync(command, args, { cwd, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], ...options });
const git = (cwd, ...args) => run(cwd, "git", ["-c", "core.hooksPath=/dev/null", ...args]).trim();
function insist(condition, message) { if (!condition) throw new Error(message); }
function walk(root, relative = "") {
  return readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap(entry => {
    if (entry.name === ".git") return [];
    const file = relative ? `${relative}/${entry.name}` : entry.name;
    insist(!entry.isSymbolicLink(), `Symlinks are not supported: ${file}`);
    return entry.isDirectory() ? walk(root, file) : [file];
  }).sort();
}
function readPolicy(root) {
  const manifest = path.join(root, policyRoot, "exclude.txt");
  insist(existsSync(manifest), "Committed exclusion manifest is required.");
  const globs = readFileSync(manifest, "utf8").split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  insist(globs.includes("logs/**") && globs.includes("docs/operations/SITE_PRIVATE.md") && globs.includes(formerNamePolicyPath), "Required private policy: exclude logs/**, the private site record and the former-names policy.");
  const patterns = globs.map(glob => {
    insist(!glob.startsWith("/") && !glob.split("/").includes("..") && !glob.includes("\\"), `Unsafe exclusion: ${glob}`);
    const regex = glob.split("**").map(part => part.split("*").map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")).join(".*");
    return new RegExp(`^${regex}$`);
  });
  const handoff = "docs/DEVELOPMENT_HANDOFF.md";
  insist(patterns.some(pattern => pattern.test(handoff)) || existsSync(path.join(root, policyRoot, "replace", handoff)), "Required private policy: exclude or replace the private handoff.");
  return patterns;
}
function readAllowlist(root) {
  const file = path.join(root, policyRoot, "allowlist.json");
  if (!existsSync(file)) return { omittedPaths: [], privateRepositories: [] };
  const policy = JSON.parse(readFileSync(file, "utf8"));
  insist(policy && typeof policy === "object" && !Array.isArray(policy)
    && Object.keys(policy).every(key => ["omittedPaths", "privateRepositories"].includes(key)), "Unknown publication allowlist policy.");
  for (const kind of ["omittedPaths", "privateRepositories"]) {
    policy[kind] ??= [];
    insist(Array.isArray(policy[kind]), `Invalid allowlist: ${kind}`);
    for (const entry of policy[kind]) insist(entry && typeof entry.file === "string" && entry.file.length > 0
      && !entry.file.startsWith("/") && !entry.file.split("/").includes("..") && !/[\\*\r\n]/.test(entry.file)
      && typeof entry.literal === "string" && entry.literal.length > 0
      && typeof entry.reason === "string" && entry.reason.trim().length > 0 && !/[\r\n]/.test(entry.reason),
    "Allowlist entries require an exact file, literal and one-line reason.");
  }
  return policy;
}
function withoutAllowedReferences(text, file, entries) {
  for (const entry of entries) if (entry.file === file) text = text.split(entry.literal).join("");
  return text;
}
function omittedTarget(source, target, omitted, patterns) {
  let decoded;
  try { decoded = decodeURIComponent(target.replace(/^<|>$/g, "").split(/[?#]/)[0]); } catch { return false; }
  const github = decoded.match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:blob|tree)\/[^/]+\/(.*)$/);
  if (github) decoded = `/${github[1]}`;
  else if (/^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith("//")) return false;
  if (!decoded) return false;
  const resolved = (decoded.startsWith("/") ? decoded.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(source), decoded))).replace(/\/$/, "");
  return omitted.has(resolved) || patterns.some(pattern => pattern.test(resolved) || pattern.test(`${resolved}/`));
}
function unwrapLinks(text, source, omitted, patterns, historical) {
  const isOmitted = target => omittedTarget(source, target, omitted, patterns) || historical(target);
  const references = new Map();
  text = text.replace(/^ {0,3}\[([^\]]+)\]:\s*(\S+)(?:[^\n]*)$/gm, (whole, label, target) => {
    if (!isOmitted(target)) return whole;
    references.set(label.toLowerCase(), true); return "";
  });
  return text.replace(/!?\[([^\]\n]*(?:\[[^\]]*\][^\]\n]*)*)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g,
    (whole, label, target) => isOmitted(target) ? label : whole)
    .replace(/!?\[([^\]\n]+)\]\[([^\]\n]*)\]/g, (whole, label, ref) => references.has((ref || label).toLowerCase()) ? label : whole)
    .replace(/\[([^\]\n]+)\](?![[(])/g, (whole, label) => references.has(label.toLowerCase()) ? label : whole)
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (whole, target, label) => isOmitted(target) ? label : whole)
    .replace(/<img\b[^>]*src=["']([^"']+)["'][^>]*>/gi, (whole, target) => isOmitted(target) ? (whole.match(/alt=["']([^"']*)["']/i)?.[1] ?? "") : whole);
}
function committedFiles(source, revision) {
  return run(source, "git", ["ls-tree", "-r", "-z", revision]).split("\0").filter(Boolean).map(entry => {
    const tab = entry.indexOf("\t"), [mode, type, blob] = entry.slice(0, tab).split(" ");
    insist(type === "blob" && ["100644", "100755"].includes(mode), "Source symlinks and submodules are not supported.");
    return { file: entry.slice(tab + 1), blob, mode };
  });
}
// Read object bytes directly: checkout/archive attributes must never alter this boundary.
export function exportCommittedTree(source, revision, tree) {
  const committed = committedFiles(source, revision);
  if (!committed.length) return;
  const blobs = run(source, "git", ["cat-file", "--batch"], {
    input: committed.map(entry => entry.blob + "\n").join(""),
    encoding: null, stdio: ["pipe", "pipe", "pipe"],
  });
  let offset = 0;
  for (const entry of committed) {
    const end = blobs.indexOf(10, offset);
    const [blob, type, length] = blobs.subarray(offset, end).toString("ascii").split(" ");
    const size = Number(length), start = end + 1;
    insist(end >= offset && blob === entry.blob && type === "blob" && Number.isSafeInteger(size) && size >= 0
      && start + size < blobs.length && blobs[start + size] === 10, "Invalid cat-file blob response.");
    const full = path.join(tree, entry.file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, blobs.subarray(start, start + size));
    chmodSync(full, entry.mode === "100755" ? 0o755 : 0o644);
    offset = start + size + 1;
  }
  insist(offset === blobs.length, "Unexpected trailing cat-file output.");
}
// Separately callable so tests can corrupt an export and exercise the actual CLI guards.
export function verifyCommittedTree(source, revision, tree) {
  const original = walk(tree);
  const committed = committedFiles(source, revision);
  insist(JSON.stringify(original) === JSON.stringify(committed.map(entry => entry.file).sort()), "archive differs from the committed tree (file list; export attributes are unsupported).");
  const algorithm = git(source, "rev-parse", "--show-object-format");
  for (const entry of committed) {
    const bytes = readFileSync(path.join(tree, entry.file));
    const hash = createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    insist(hash === entry.blob, `archive differs from the committed tree (content): ${entry.file}`);
  }
  return original;
}

// Process-group fixture pins hash exact source inputs (#711). Record them before any
// omission, replacement or rewrite so the export can carry each reviewed pin forward.
const fixtureGroupsPath = "config/unit-test-groups.json";
const fixtureDigest = file => createHash("sha256").update(readFileSync(file, "utf8")).digest("hex");
function sourceFixtureDigests(tree) {
  const full = path.join(tree, fixtureGroupsPath), digests = new Map();
  if (!existsSync(full)) return digests;
  for (const group of Object.values(JSON.parse(readFileSync(full, "utf8")).serialGroups ?? {})) {
    for (const file of Object.keys(group.fixtureRoots ?? {})) {
      if (!digests.has(file) && existsSync(path.join(tree, file))) digests.set(file, fixtureDigest(path.join(tree, file)));
    }
  }
  return digests;
}
// Re-pin a retained fixture the export rewrote, only when its source pin was reviewed for the
// committed content; omitted fixtures keep their pin and are skipped by the fixture check.
function refreshFixturePins(tree, before) {
  const full = path.join(tree, fixtureGroupsPath);
  if (!before.size || !existsSync(full)) return;
  const groups = JSON.parse(readFileSync(full, "utf8"));
  let changed = false;
  for (const [name, group] of Object.entries(groups.serialGroups ?? {})) {
    for (const [file, pin] of Object.entries(group.fixtureRoots ?? {})) {
      const target = path.join(tree, file);
      if (!before.has(file) || !existsSync(target)) continue;
      const after = fixtureDigest(target);
      if (after === before.get(file)) continue;
      insist(pin === before.get(file), `Fixture binding ${file} in ${name} is stale in the source; review isolation and refresh it first.`);
      group.fixtureRoots[file] = after;
      changed = true;
    }
  }
  if (changed) writeFileSync(full, JSON.stringify(groups, null, 2) + "\n");
}

// Scan and rewrite an exported staging tree in place before publishing it.
export function scanSnapshotTree(tree, { source, out, publicRepo, original = walk(tree), privateInput }) {
  readPrivateIdentifiers(tree, source, out, privateInput);
  insist(!refusedLiteralIn(publicRepo), "Refused private identifier in --public-repo.");
  const patterns = readPolicy(tree);
  const allowlist = readAllowlist(tree);
  const markers = contractMarkers(tree);
  const sourceValues = readSourceValuePolicy(tree);
  const fixtureDigests = sourceFixtureDigests(tree);
  // An allowance is used only when it covers an actual guard match in the final text of a guarded record.
  const usedAllowances = new Set();
  const sourceValueDetail = (text, file) => {
    const allowances = sourceValues.allowed.filter(entry => entry.file === file);
    for (const entry of allowances) for (const rule of sourceValueRules) {
      for (const match of rule.find(text)) {
        for (let at = text.indexOf(entry.literal); at !== -1; at = text.indexOf(entry.literal, at + 1)) {
          if (at <= match.index && match.index + match.length <= at + entry.literal.length) usedAllowances.add(entry);
        }
      }
    }
    for (const entry of allowances) text = text.split(entry.literal).join("");
    const hit = sourceValueRules.find(rule => rule.find(text).length > 0);
    insist(!hit, `Source-workbook value (${hit?.category}) remains in ${file}; add a keyed redaction or an explicit allowance.`);
  };
  // Errors name the category and file, never the derived value.
  const contractDetail = (text, file) => { const hit = markers.find(marker => marker.pattern.test(text)); insist(!hit, `Retired importer-contract detail (${hit?.category}) remains in ${file}`); };
  const omitted = new Set(original.filter(file => patterns.some(pattern => pattern.test(file))));
  const omittedFiles = [...omitted];
  const replacements = path.join(tree, policyRoot, "replace"), replacedFiles = new Set();
  if (existsSync(replacements)) for (const file of walk(replacements)) {
    replacedFiles.add(file);
    insist(!patterns.some(pattern => pattern.test(file)), `Replacement is excluded: ${file}`);
    mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
    writeFileSync(path.join(tree, file), readFileSync(path.join(replacements, file)));
  }
  for (const file of omitted) rmSync(path.join(tree, file));
  // A directory disappears only when all of its files were omitted.
  const retained = walk(tree);
  const retainedFiles = new Set(retained), retainedPaths = new Set(retained);
  applySourceValueRedactions(tree, sourceValues.redactions, retainedFiles, replacedFiles);
  for (const entry of sourceValues.allowed) insist(retainedFiles.has(entry.file) && isRetainedRecord(entry.file), `Stale source-value allowance in ${entry.file}; remove it.`);
  for (const file of retained) for (let directory = path.posix.dirname(file); directory !== "."; directory = path.posix.dirname(directory)) retainedPaths.add(directory);
  for (const file of [...omitted]) {
    for (let directory = path.posix.dirname(file); directory !== "."; directory = path.posix.dirname(directory)) {
      if (!retained.some(candidate => candidate.startsWith(`${directory}/`))) omitted.add(directory);
    }
  }
  for (const file of walk(tree)) {
    insist(!refusedLiteralIn(file), "Refused private identifier in a retained path name.");
    const pathToken = refusedTokenIn(file, sourceValues.refusedTokens);
    insist(!pathToken, `Refused value (${pathToken?.category} ${pathToken?.id}) in a retained path name.`);
    const tokenDetail = (content, label) => { const hit = refusedTokenIn(content, sourceValues.refusedTokens); insist(!hit, `Refused value (${hit?.category} ${hit?.id}) remains in ${label}`); };
    const full = path.join(tree, file), bytes = readFileSync(full);
    let text = bytes.toString("utf8");
    if (bytes.includes(0) || !Buffer.from(text).equals(bytes)) {
      // A guarded record must stay checkable: an encoding defect must not switch the source-value guard off.
      insist(!isRetainedRecord(file), `Retained record is not plain UTF-8 text: ${file}`);
      if (!isSourceOrTest(file)) insist(!containsPrivateRepository(bytes.toString("latin1")), `Private repository reference in binary asset (regenerate it): ${file}`);
      insist(!hostIdentifierIn(bytes.toString("latin1")), `Host-specific identifier in binary asset (regenerate it): ${file}`);
      insist(!refusedLiteralIn(bytes.toString("latin1")), `Refused private identifier in binary asset (regenerate it): ${file}`);
      // Latin-1 sees single-byte text; UTF-8 also sees a multi-byte ellipsis in an abbreviated hash.
      contractDetail(bytes.toString("latin1"), file); contractDetail(bytes.toString("utf8"), file);
      tokenDetail(bytes.toString("latin1"), `binary asset (regenerate it): ${file}`); tokenDetail(bytes.toString("utf8"), `binary asset (regenerate it): ${file}`);
      continue;
    }
    text = substituteHostIdentifiers(text);
    insist(!refusedLiteralIn(text), `Refused private identifier remains in ${file} (replace it with a neutral value)`);
    if (/\.(md|html?)$/i.test(file) && !isSourceOrTest(file) && !file.startsWith(`${policyRoot}/`)) {
      text = unwrapLinks(text, file, omitted, patterns, target => {
        const route = privateRepositoryRoute(target, retainedFiles, retainedPaths);
        return route !== null && !route.counterpart;
      });
    }
    if (!isSourceOrTest(file)) {
      text = rewriteRepositoryReferences(text, publicRepo, retainedFiles, retainedPaths);
      const checked = withoutAllowedReferences(text, file, allowlist.privateRepositories);
      insist(!containsPrivateRepository(checked), `Private repository reference remains: ${file}`);
    }
    if (!file.startsWith(`${policyRoot}/`) && /\.(md|html?)$/.test(file)) {
      for (const match of text.matchAll(/(?:\]\(|(?:href|src)=["'])([^\s)"']+)/g)) insist(!omittedTarget(file, match[1], omitted, patterns), `Omitted link remains in ${file}`);
      for (const match of text.matchAll(/`([^`\n]+)`/g)) insist(!omittedTarget(file, match[1], omitted, patterns), `Omitted path reference remains in ${file}`);
    }
    if (isExecutableOrConfig(file)) {
      const checked = withoutAllowedReferences(text, file, allowlist.omittedPaths);
      for (const target of omittedFiles) insist(!checked.includes(target), `Omitted file reference in ${file}: ${target}`);
    }
    const host = hostIdentifierIn(text);
    insist(!host, `Host-specific identifier remains in ${file} (exclude it or add a substitution)`);
    contractDetail(text, file);
    if (isRetainedRecord(file)) sourceValueDetail(text, file);
    tokenDetail(text, file);
    writeFileSync(full, text);
  }
  for (const entry of sourceValues.allowed) insist(usedAllowances.has(entry), `Stale source-value allowance in ${entry.file}; remove it.`);
  refreshFixturePins(tree, fixtureDigests);
  return patterns;
}

function main() {
  const args = process.argv.slice(2), options = {};
  for (let i = 0; i < args.length; i += 2) {
    insist(["--rev", "--out", "--public-repo", "--commit-date"].includes(args[i]) && args[i + 1] && !Object.hasOwn(options, args[i]), "Usage: --rev <commit> --out <empty directory> [--public-repo owner/name] [--commit-date ISO-UTC]");
    options[args[i]] = args[i + 1];
  }
  insist(options["--rev"] && options["--out"], "--rev and --out are required.");
  const publicRepo = options["--public-repo"] ?? defaultPublicRepository;
  insist(/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(publicRepo), "Invalid public repository.");
  const date = options["--commit-date"] ?? "2000-01-01T00:00:00Z";
  insist(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(date) && !Number.isNaN(Date.parse(date)), "Commit date must be an ISO UTC timestamp.");
  const source = git(process.cwd(), "rev-parse", "--show-toplevel");
  insist(!git(source, "status", "--porcelain", "--untracked-files=all"), "Source checkout is dirty; commit the reviewed content first.");
  const revision = git(source, "rev-parse", "--verify", "--end-of-options", `${options["--rev"]}^{commit}`);
  const entries = git(source, "ls-tree", "-r", revision);
  insist(!/^(120000|160000) /m.test(entries), "Source symlinks and submodules are not supported.");
  const out = path.resolve(options["--out"]);
  insist(existsSync(out) && lstatSync(out).isDirectory() && !lstatSync(out).isSymbolicLink() && readdirSync(out).length === 0, "Output must be an existing empty directory.");
  const temporary = mkdtempSync(path.join(os.tmpdir(), "scopesigma-public-"));
  try {
    const tree = path.join(temporary, "tree"); mkdirSync(tree);
    exportCommittedTree(source, revision, tree);
    const original = verifyCommittedTree(source, revision, tree);
    const patterns = scanSnapshotTree(tree, { source, out, publicRepo, original, privateInput: process.env.SCOPESIGMA_SNAPSHOT_PRIVATE });
    const checker = path.join(tree, "scripts/dev/check-doc-links.mjs");
    if (existsSync(checker)) run(tree, process.execPath, [checker, "--root", tree]);
    // An empty template prevents system/global template hooks, refs or config entering the new repository.
    const template = path.join(temporary, "empty-template"); mkdirSync(template);
    git(tree, "init", "--quiet", "--initial-branch=main", "--object-format=sha1", `--template=${template}`);
    git(tree, "add", "--all", "--force");
    run(tree, "git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "commit", "--quiet", "--no-verify", "-m", "Public source snapshot"], { env: { ...env, GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    insist(git(tree, "rev-list", "--all", "--count") === "1", "Snapshot has more than one commit.");
    insist(git(tree, "for-each-ref", "--format=%(refname)") === "refs/heads/main", "Unexpected refs.");
    insist(!git(tree, "remote") && !git(tree, "status", "--porcelain"), "Snapshot is not clean or has remotes.");
    insist(git(tree, "show", "-s", "--format=%an <%ae>|%cn <%ce>") === `${identity.name} <${identity.email}>|${identity.name} <${identity.email}>`, "Unexpected identity.");
    const files = walk(tree); insist(!files.some(file => patterns.some(pattern => pattern.test(file))), "Excluded path survived.");
    const manifest = { sourceRevision: revision, publicRepository: publicRepo, commitDate: date, fileCount: files.length, treeHash: git(tree, "rev-parse", "HEAD^{tree}"), commitHash: git(tree, "rev-parse", "HEAD"), fileListSha256: createHash("sha256").update(files.join("\0") + "\0").digest("hex"), docLinks: existsSync(checker) ? "PASS" : "NOT_PRESENT" };
    writeFileSync(path.join(tree, ".git/public-snapshot-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    // Copy only the independently initialized snapshot, never any source repository metadata.
    run(tree, "cp", ["-a", `${tree}/.`, out]);
    console.log(JSON.stringify(manifest, null, 2));
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
// Run as a CLI only; realpath matches import.meta.url, which Node resolves through symlinks.
const invokedPath = (() => { try { return realpathSync(process.argv[1] ?? ""); } catch { return ""; } })();
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  try { main(); } catch (error) { console.error(redactRefused(`public-snapshot: ${error.message}${error.stderr ? `\n${error.stderr}` : ""}`)); process.exitCode = 1; }
}
